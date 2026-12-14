use std::{
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};

const MAX_HISTORY_BYTES: usize = 12 * 1024;
const MAX_HISTORY_TURNS: i64 = 10;
const MAX_RECALL_BYTES: usize = 2048;
const MAX_RECALL_TURNS: i64 = 3;

fn memory_query(input: &str) -> Option<String> {
    // Quote literal terms so an input cannot inject FTS operators. Words
    // that are unlikely to select useful history don't consume the budget.
    let mut terms = Vec::new();
    for term in input.split(|c: char| !c.is_alphanumeric()) {
        if term.chars().take(4).count() < 4 {
            continue;
        }
        let term = term.chars().take(48).collect::<String>().to_lowercase();
        if [
            "about", "after", "again", "before", "could", "does", "from", "have", "please",
            "remember", "should", "some", "tell", "that", "them", "then", "there", "they", "this",
            "want", "what", "when", "where", "which", "with", "would", "your",
        ]
        .contains(&term.as_str())
            || terms.contains(&term)
        {
            continue;
        }
        terms.push(term);
        if terms.len() == 8 {
            break;
        }
    }
    if terms.is_empty() {
        return None;
    }
    Some(
        terms
            .into_iter()
            .map(|word| format!("\"{word}\""))
            .collect::<Vec<_>>()
            .join(" OR "),
    )
}
const MAX_STORED_REPLY_BYTES: usize = 64 * 1024;

pub(crate) struct Store(Connection);

pub(crate) struct Snapshot {
    pub(crate) messages: Vec<Value>,
    profile_version: i64,
    last_turn: i64,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn home_path() -> Result<PathBuf, &'static str> {
    if let Some(path) = env::var_os("VECTRA_CHAT_DB").filter(|v| !v.is_empty()) {
        return Ok(path.into());
    }
    if let Some(path) = env::var_os("XDG_STATE_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        && path.is_absolute()
    {
        return Ok(path.join("vectra-chat/state.sqlite3"));
    }
    env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(|home| PathBuf::from(home).join(".local/state/vectra-chat/state.sqlite3"))
        .ok_or("Set VECTRA_CHAT_DB to a local database path.")
}

fn prepare_file(path: &Path) -> Result<(), &'static str> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|_| "Could not create the Vectra state directory.")?;
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let meta = fs::symlink_metadata(path)
                .map_err(|_| "Could not inspect the Vectra state file.")?;
            if !meta.is_file() {
                return Err("The Vectra state path must name a regular file.");
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o077 != 0 {
                    return Err("The Vectra state file must be private (chmod 600).");
                }
            }
            Ok(())
        }
        Err(_) => Err("Could not create the private Vectra state file."),
    }
}

impl Store {
    pub(crate) fn open() -> Result<Self, &'static str> {
        let path = home_path()?;
        prepare_file(&path)?;
        let db = Connection::open(path).map_err(|_| "Could not open Vectra's local state.")?;
        Self::init(db).map_err(|_| "Could not initialize Vectra's local state.")
    }

    fn init(mut db: Connection) -> rusqlite::Result<Self> {
        db.busy_timeout(Duration::from_secs(3))?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
             CREATE TABLE IF NOT EXISTS profiles (
               id TEXT PRIMARY KEY, system TEXT NOT NULL, version INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS turns (
               agent TEXT NOT NULL REFERENCES profiles(id),
               thread TEXT NOT NULL, sequence INTEGER NOT NULL,
               user_text TEXT NOT NULL, assistant_text TEXT NOT NULL,
               PRIMARY KEY(agent, thread, sequence)
             );
             CREATE TABLE IF NOT EXISTS jobs (
               id TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES profiles(id),
               thread TEXT NOT NULL, workspace TEXT NOT NULL, state TEXT NOT NULL,
               session_id TEXT, result TEXT
             );
             CREATE UNIQUE INDEX IF NOT EXISTS one_running_worker_per_workspace
               ON jobs(workspace) WHERE state='running';
             INSERT OR IGNORE INTO profiles (id, system, version) VALUES ('default', '', 1);",
        )?;
        let migration = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let fts_exists = migration.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='turn_search')",
            [],
            |row| row.get::<_, bool>(0),
        )?;
        if !fts_exists {
            migration.execute_batch(
                "CREATE VIRTUAL TABLE turn_search USING fts5(
                   user_text, assistant_text, content='turns', content_rowid='rowid'
                 );
                 CREATE TRIGGER turns_search_insert AFTER INSERT ON turns BEGIN
                   INSERT INTO turn_search(rowid, user_text, assistant_text)
                   VALUES (new.rowid, new.user_text, new.assistant_text);
                 END;
                 CREATE TRIGGER turns_search_delete AFTER DELETE ON turns BEGIN
                   INSERT INTO turn_search(turn_search, rowid, user_text, assistant_text)
                   VALUES ('delete', old.rowid, old.user_text, old.assistant_text);
                 END;
                 INSERT INTO turn_search(turn_search) VALUES ('rebuild');",
            )?;
        }
        migration.commit()?;
        Ok(Self(db))
    }

    pub(crate) fn set_profile(&self, id: &str, system: &str) -> Result<(), &'static str> {
        if !valid_id(id) {
            return Err("Agent IDs must use 1–64 letters, digits, hyphens, or underscores.");
        }
        self.0
            .execute(
                "INSERT INTO profiles (id, system, version) VALUES (?1, ?2, 1)
             ON CONFLICT(id) DO UPDATE SET system=excluded.system, version=profiles.version+1
             WHERE profiles.system <> excluded.system",
                params![id, system],
            )
            .map_err(|_| "Could not save the agent profile.")?;
        Ok(())
    }

    pub(crate) fn profiles(&self) -> Result<Vec<String>, &'static str> {
        let mut stmt = self
            .0
            .prepare("SELECT id FROM profiles ORDER BY id")
            .map_err(|_| "Could not list agent profiles.")?;
        stmt.query_map([], |row| row.get(0))
            .and_then(|rows| rows.collect())
            .map_err(|_| "Could not list agent profiles.")
    }

    pub(crate) fn begin_job(
        &self,
        agent: &str,
        thread: &str,
        job: &str,
        workspace: &str,
    ) -> Result<(), &'static str> {
        if ![agent, thread, job].into_iter().all(valid_id) {
            return Err(
                "Agent, thread and job IDs must use 1–64 letters, digits, hyphens, or underscores.",
            );
        }
        let reserved = self
            .0
            .execute(
                "INSERT INTO jobs (id, agent, thread, workspace, state)
             SELECT ?1, ?2, ?3, ?4, 'running'
             WHERE NOT EXISTS (
               SELECT 1 FROM jobs WHERE state='running' AND (
                 workspace=?4 OR substr(workspace, 1, length(?4)+1)=?4||?5
                 OR substr(?4, 1, length(workspace)+1)=workspace||?5
               )
             )",
                params![job, agent, thread, workspace, std::path::MAIN_SEPARATOR_STR],
            )
            .map_err(|_| "Could not reserve the job: check the agent and use a new job ID.")?;
        if reserved != 1 {
            return Err(
                "A running worker already owns that workspace or an overlapping directory.",
            );
        }
        Ok(())
    }

    pub(crate) fn attach_worker(&self, job: &str, session: &str) -> Result<(), &'static str> {
        self.0.execute(
            "UPDATE jobs SET session_id=?2 WHERE id=?1 AND state='running' AND session_id IS NULL",
            params![job, session],
        ).ok().filter(|n| *n == 1).map(|_| ())
         .ok_or("Could not save the worker session. No task was sent.")
    }

    pub(crate) fn finish_job(
        &self,
        job: &str,
        state: &str,
        result: &str,
    ) -> Result<Value, &'static str> {
        self.0
            .execute(
                "UPDATE jobs SET state=?2, result=?3 WHERE id=?1 AND state='running'",
                params![job, state, result],
            )
            .ok()
            .filter(|n| *n == 1)
            .ok_or("Could not save the worker's final status. Inspect the job before retrying.")?;
        Ok(json!({"id": job, "state": state, "result": result}))
    }

    pub(crate) fn jobs(&self, agent: &str, thread: &str) -> Result<Vec<Value>, &'static str> {
        if !valid_id(agent) || !valid_id(thread) {
            return Err(
                "Agent and thread IDs must use 1–64 letters, digits, hyphens, or underscores.",
            );
        }
        let mut statement = self
            .0
            .prepare(
                "SELECT id, workspace, state, session_id, result FROM jobs
             WHERE agent=?1 AND thread=?2 ORDER BY rowid DESC LIMIT 50",
            )
            .map_err(|_| "Could not read worker jobs.")?;
        statement
            .query_map(params![agent, thread], |row| {
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "workspace": row.get::<_, String>(1)?,
                    "state": row.get::<_, String>(2)?,
                    "sessionId": row.get::<_, Option<String>>(3)?,
                    "result": row.get::<_, Option<String>>(4)?,
                }))
            })
            .and_then(|rows| rows.collect())
            .map_err(|_| "Could not read worker jobs.")
    }

    pub(crate) fn recall(
        &self,
        agent: &str,
        thread: &str,
        query: &str,
    ) -> Result<Vec<Value>, &'static str> {
        if !valid_id(agent) || !valid_id(thread) {
            return Err(
                "Agent and thread IDs must use 1–64 letters, digits, hyphens, or underscores.",
            );
        }
        // Quote user terms so FTS operators, syntax, and column selectors
        // cannot change either the search semantics or the thread boundary.
        let terms = query
            .split(|ch: char| !ch.is_alphanumeric())
            .filter(|term| !term.is_empty())
            .take(12)
            .map(|term| format!("\"{}\"", term.chars().take(64).collect::<String>()))
            .collect::<Vec<_>>();
        if terms.is_empty() {
            return Err("Enter a word or phrase to search.");
        }
        let mut statement = self
            .0
            .prepare(
                "SELECT turns.sequence, snippet(turn_search, -1, '[', ']', ' … ', 32)
             FROM turn_search JOIN turns ON turns.rowid=turn_search.rowid
             WHERE turn_search MATCH ?1 AND turns.agent=?2 AND turns.thread=?3
             ORDER BY bm25(turn_search), turns.sequence DESC LIMIT 5",
            )
            .map_err(|_| "Could not search this chat.")?;
        statement
            .query_map(params![terms.join(" AND "), agent, thread], |row| {
                Ok(json!({
                    "turn": row.get::<_, i64>(0)?,
                    "excerpt": row.get::<_, String>(1)?,
                }))
            })
            .and_then(|rows| rows.collect())
            .map_err(|_| "Could not search this chat.")
    }

    #[cfg(test)]
    pub(crate) fn snapshot(&self, agent: &str, thread: &str) -> Result<Snapshot, &'static str> {
        self.snapshot_for(agent, thread, "")
    }

    pub(crate) fn snapshot_for(
        &self,
        agent: &str,
        thread: &str,
        input: &str,
    ) -> Result<Snapshot, &'static str> {
        if !valid_id(agent) || !valid_id(thread) {
            return Err(
                "Agent and thread IDs must use 1–64 letters, digits, hyphens, or underscores.",
            );
        }
        let tx = self
            .0
            .unchecked_transaction()
            .map_err(|_| "Could not read one consistent chat snapshot.")?;
        let profile = tx
            .query_row(
                "SELECT system, version FROM profiles WHERE id=?1",
                [agent],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(|_| "Could not read the agent profile.")?;
        let (system, profile_version) =
            profile.ok_or("Unknown agent. Use profile to create it first.")?;
        let mut stmt = tx
            .prepare(
                "SELECT sequence, user_text, assistant_text FROM turns
             WHERE agent=?1 AND thread=?2 ORDER BY sequence DESC LIMIT ?3",
            )
            .map_err(|_| "Could not read the chat history.")?;
        let mut rows = stmt
            .query(params![agent, thread, MAX_HISTORY_TURNS])
            .map_err(|_| "Could not read the chat history.")?;
        let mut recent = Vec::new();
        let mut left = MAX_HISTORY_BYTES;
        let mut last_turn = 0;
        while let Some(row) = rows
            .next()
            .map_err(|_| "Could not read the chat history.")?
        {
            let sequence: i64 = row.get(0).map_err(|_| "Invalid chat history.")?;
            let user: String = row.get(1).map_err(|_| "Invalid chat history.")?;
            let assistant: String = row.get(2).map_err(|_| "Invalid chat history.")?;
            last_turn = last_turn.max(sequence);
            let bytes = user.len() + assistant.len();
            if bytes > left {
                break;
            }
            left -= bytes;
            recent.push((sequence, user, assistant));
        }
        drop(rows);
        drop(stmt);
        let mut recalled = Vec::new();
        if let Some(query) = memory_query(input).filter(|_| last_turn > 0) {
            let oldest_recent = recent
                .last()
                .map_or(last_turn.saturating_add(1), |row| row.0);
            let mut query_stmt = tx
                .prepare(
                    "SELECT turns.sequence, turns.user_text, turns.assistant_text
                 FROM turn_search JOIN turns ON turns.rowid=turn_search.rowid
                 WHERE turn_search MATCH ?1 AND turns.agent=?2 AND turns.thread=?3
                   AND turns.sequence < ?4
                 ORDER BY bm25(turn_search), turns.sequence DESC LIMIT ?5",
                )
                .map_err(|_| "Could not recall relevant older chat.")?;
            let mut hits = query_stmt
                .query(params![
                    query,
                    agent,
                    thread,
                    oldest_recent,
                    MAX_RECALL_TURNS
                ])
                .map_err(|_| "Could not recall relevant older chat.")?;
            let mut left = MAX_RECALL_BYTES;
            while let Some(row) = hits
                .next()
                .map_err(|_| "Could not recall relevant older chat.")?
            {
                let sequence: i64 = row.get(0).map_err(|_| "Invalid recalled chat.")?;
                let user: String = row.get(1).map_err(|_| "Invalid recalled chat.")?;
                let assistant: String = row.get(2).map_err(|_| "Invalid recalled chat.")?;
                let bytes = user.len() + assistant.len();
                if bytes <= left {
                    left -= bytes;
                    recalled.push((sequence, user, assistant));
                }
            }
            recalled.sort_unstable_by_key(|row| row.0);
        }
        tx.commit()
            .map_err(|_| "Could not finish reading the chat snapshot.")?;
        let mut messages = Vec::new();
        if !system.is_empty() {
            messages.push(json!({"role":"system","content":system}));
        }
        for (_, user, assistant) in recalled.into_iter().chain(recent.into_iter().rev()) {
            messages.push(json!({"role":"user","content":user}));
            messages.push(json!({"role":"assistant","content":assistant}));
        }
        Ok(Snapshot {
            messages,
            profile_version,
            last_turn,
        })
    }

    pub(crate) fn append(
        &mut self,
        agent: &str,
        thread: &str,
        snapshot: &Snapshot,
        user: &str,
        assistant: &str,
    ) -> Result<(), &'static str> {
        if assistant.len() > MAX_STORED_REPLY_BYTES {
            return Err("The reply is too large to save in this prototype.");
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "Could not open the chat write transaction.")?;
        let changed = tx
            .execute(
                "INSERT INTO turns (agent, thread, sequence, user_text, assistant_text)
             SELECT ?1, ?2, ?3 + 1, ?4, ?5
             WHERE (SELECT version FROM profiles WHERE id=?1)=?6
               AND (SELECT COALESCE(MAX(sequence),0) FROM turns WHERE agent=?1 AND thread=?2)=?3",
                params![
                    agent,
                    thread,
                    snapshot.last_turn,
                    user,
                    assistant,
                    snapshot.profile_version
                ],
            )
            .map_err(|_| "Could not write the chat turn.")?;
        if changed != 1 {
            return Err(
                "The thread or agent profile changed during this reply. Retry against the latest state.",
            );
        }
        tx.commit().map_err(|_| "Could not save the chat turn.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_and_threads_are_isolated_and_custom_prompt_stays_first() {
        let mut store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        store.set_profile("code", "Be concise.").unwrap();
        let before = store.snapshot("code", "bug").unwrap();
        store
            .append("code", "bug", &before, "fix it", "what file?")
            .unwrap();
        let saved = store.snapshot("code", "bug").unwrap();
        assert_eq!(
            saved.messages,
            vec![
                json!({"role":"system","content":"Be concise."}),
                json!({"role":"user","content":"fix it"}),
                json!({"role":"assistant","content":"what file?"}),
            ]
        );
        assert_eq!(store.snapshot("code", "other").unwrap().messages.len(), 1);
        assert!(
            store
                .snapshot("default", "bug")
                .unwrap()
                .messages
                .is_empty()
        );
        assert_eq!(store.profiles().unwrap(), vec!["code", "default"]);
    }

    #[test]
    fn does_not_mix_replies_after_concurrent_chat_or_profile_changes() {
        let mut store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        let before = store.snapshot("default", "main").unwrap();
        store
            .append("default", "main", &before, "first", "one")
            .unwrap();
        assert!(
            store
                .append("default", "main", &before, "stale", "two")
                .is_err()
        );

        let before = store.snapshot("default", "main").unwrap();
        store.set_profile("default", "Different prompt.").unwrap();
        assert!(
            store
                .append("default", "main", &before, "stale", "two")
                .is_err()
        );
    }

    #[test]
    fn relevant_older_turns_are_recalled_without_crossing_threads() {
        let mut store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        for (thread, value) in [
            ("main", "primary atlas code: ABC"),
            ("other", "private atlas code: XYZ"),
        ] {
            let before = store.snapshot("default", thread).unwrap();
            store
                .append(
                    "default",
                    thread,
                    &before,
                    "Record the atlas codename.",
                    value,
                )
                .unwrap();
        }
        for n in 1..=MAX_HISTORY_TURNS {
            let before = store.snapshot("default", "main").unwrap();
            store
                .append(
                    "default",
                    "main",
                    &before,
                    &format!("Day {n}"),
                    "Regular update.",
                )
                .unwrap();
        }
        assert!(
            !store
                .snapshot("default", "main")
                .unwrap()
                .messages
                .iter()
                .any(|m| m["content"] == "primary atlas code: ABC")
        );
        let result = store
            .snapshot_for("default", "main", "What was our atlas codename?")
            .unwrap();
        assert_eq!(
            result.messages.first().unwrap()["content"],
            "Record the atlas codename."
        );
        assert_eq!(result.messages[1]["content"], "primary atlas code: ABC");
        assert!(
            !result
                .messages
                .iter()
                .any(|m| m["content"] == "private atlas code: XYZ")
        );
    }

    #[test]
    fn large_message_remains_stored_but_is_not_pulled_into_context() {
        let mut store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        let before = store.snapshot("default", "main").unwrap();
        store
            .append(
                "default",
                "main",
                &before,
                "question",
                &"x".repeat(MAX_HISTORY_BYTES),
            )
            .unwrap();
        let after = store.snapshot("default", "main").unwrap();
        assert!(after.messages.is_empty());
        assert_eq!(after.last_turn, 1);
    }
    #[test]
    fn recall_finds_old_text_but_never_crosses_agent_or_thread() {
        let mut store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        store.set_profile("other", "").unwrap();
        let before = store.snapshot("default", "main").unwrap();
        store
            .append("default", "main", &before, "Keep the login flow", "Agreed.")
            .unwrap();
        let before = store.snapshot("other", "main").unwrap();
        store
            .append(
                "other",
                "main",
                &before,
                "Login in the other agent",
                "Different scope.",
            )
            .unwrap();
        let result = store.recall("default", "main", "login flow").unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0]["turn"], 1);
        assert!(result[0]["excerpt"].as_str().unwrap().contains("[login]"));
        assert!(
            store
                .recall("default", "different-thread", "login")
                .unwrap()
                .is_empty()
        );
        assert!(
            store
                .recall("default", "main", "different scope")
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn workers_can_run_in_separate_workspaces_but_not_share_a_running_checkout() {
        let store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        store.set_profile("other", "").unwrap();
        store
            .begin_job("default", "main", "one", "/worktree/one")
            .unwrap();
        store
            .begin_job("other", "review", "two", "/worktree/two")
            .unwrap();
        assert!(
            store
                .begin_job("other", "review", "three", "/worktree/one")
                .is_err()
        );
        assert!(
            store
                .begin_job("other", "review", "nested", "/worktree/one/subdir")
                .is_err()
        );
        store.attach_worker("one", "sc-session").unwrap();
        store.finish_job("one", "completed", "done").unwrap();
        assert!(
            store
                .begin_job("other", "review", "one", "/different")
                .is_err()
        );
        store
            .begin_job("other", "review", "three", "/worktree/one")
            .unwrap();
        assert_eq!(
            store.jobs("default", "main").unwrap()[0]["sessionId"],
            "sc-session"
        );
        assert_eq!(store.jobs("other", "review").unwrap().len(), 2);
    }
}

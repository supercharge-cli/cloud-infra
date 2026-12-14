#![cfg(unix)]

use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Command, Output, Stdio},
    sync::atomic::{AtomicU64, Ordering},
};

use serde_json::Value;

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    binary: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "vectra-worker-cli-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let binary = root.join("supercharge-mock");
        fs::write(
            &binary,
            r#"#!/usr/bin/env python3
import json, os, sys, time
def send(message):
    print(json.dumps({"jsonrpc":"2.0",**message}), flush=True)
def reply(i,result):
    send({"id":i,"result":result})
for line in sys.stdin:
    message = json.loads(line)
    i = message.get("id")
    method = message.get("method")
    if method == "initialize":
        reply(i, {"protocolVersion":1,"_meta":{"vectraChatModelOnlyVersion":1}})
    elif method == "_vectra/chat/complete":
        reply(i, {"text":"Chat stayed responsive."})
        if path := os.environ.get("MOCK_CHAT_MARKER"):
            open(path, "w").close()
    elif method == "session/new":
        reply(i, {"sessionId":"fixture"})
    elif method == "session/set_config_option":
        assert message["params"]["value"] == "ask"
        reply(i, {"configOptions":[{"id":"permission_mode","currentValue":"ask"}]})
    elif method == "session/prompt":
        if path := os.environ.get("MOCK_CHAT_MARKER"):
            for _ in range(150):
                if os.path.exists(path):
                    break
                time.sleep(0.02)
            else:
                reply(i, {"stopReason":"cancelled"})
                break
        send({"method":"session/update","params":{"sessionId":"fixture","update":{
            "sessionUpdate":"agent_thought_chunk","content":{"text":"do not print quiet internal thought"}
        }}})
        if os.environ.get("MOCK_NEEDS_PERMISSION") == "1":
            send({"id":"approval","method":"session/request_permission","params":{"sessionId":"fixture"}})
            permission = json.loads(next(sys.stdin))
            assert permission["result"]["outcome"]["outcome"] == "cancelled"
            next(sys.stdin)
            break
        send({"method":"session/update","params":{"sessionId":"fixture","update":{
            "sessionUpdate":"agent_message_chunk","content":{"text":"Verified result."
        }}}})
        reply(i, {"stopReason":"end_turn"})
"#,
        )
        .unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
        Self { root, binary }
    }

    fn execute(&self, args: &[&str], blocked: bool) -> Output {
        Command::new(env!("CARGO_BIN_EXE_vectra-chat"))
            .args(args)
            .env("VECTRA_SUPERCHARGE_BIN", &self.binary)
            .env("VECTRA_CHAT_DB", self.root.join("state.sqlite3"))
            .env("MOCK_NEEDS_PERMISSION", if blocked { "1" } else { "0" })
            .output()
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn worker_cli_returns_only_final_result_and_saves_it() {
    let fixture = Fixture::new();
    let path = fixture.root.to_str().unwrap();
    let result = fixture.execute(
        &["work", "default", "one", "test", path, "Verify the demo"],
        false,
    );
    assert!(result.status.success(), "{:?}", result);
    let output = String::from_utf8(result.stdout).unwrap();
    assert!(!output.contains("quiet internal thought"));
    let result: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(result["state"], "completed");
    assert_eq!(result["result"], "Verified result.");
    let jobs = fixture.execute(&["jobs", "default", "one"], false);
    let jobs: Vec<Value> = serde_json::from_slice(&jobs.stdout).unwrap();
    assert_eq!(jobs[0]["sessionId"], "fixture");
}

#[test]
fn worker_cli_stops_on_permission_instead_of_approving_it() {
    let fixture = Fixture::new();
    let path = fixture.root.to_str().unwrap();
    let result = fixture.execute(
        &["work", "default", "one", "blocked", path, "Verify the demo"],
        true,
    );
    assert!(result.status.success(), "{:?}", result);
    let result: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(result["state"], "blocked");
    assert!(
        result["result"]
            .as_str()
            .unwrap()
            .contains("without approving")
    );
}

#[test]
#[allow(
    clippy::disallowed_methods,
    reason = "The test waits on and reaps the subprocess."
)]
fn stdio_keeps_chat_responsive_while_worker_is_running() {
    let fixture = Fixture::new();
    let workspace = fixture.root.to_str().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_vectra-chat"))
        .arg("serve")
        .env("VECTRA_SUPERCHARGE_BIN", &fixture.binary)
        .env("VECTRA_CHAT_DB", fixture.root.join("state.sqlite3"))
        .env("MOCK_CHAT_MARKER", fixture.root.join("chat-processed"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    use serde_json::json;
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, "{}", json!({"id":"job","method":"job.run","params":{
        "agent":"default","thread":"main","job":"one","workspace":workspace,"brief":"Check the demo"
    }})).unwrap();
    writeln!(
        stdin,
        "{}",
        json!({"id":"chat","method":"chat.send","params":{
            "agent":"default","thread":"main","message":"Still there?"
        }})
    )
    .unwrap();
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{output:?}");
    let records: Vec<Value> = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(records.len(), 2);
    assert!(
        records
            .iter()
            .any(|r| r["id"] == "chat" && r["result"]["text"] == "Chat stayed responsive.")
    );
    assert!(
        records
            .iter()
            .any(|r| r["id"] == "job" && r["result"]["state"] == "completed")
    );
}

#[test]
#[allow(
    clippy::disallowed_methods,
    reason = "The test closes stdin and reaps this fixture process."
)]
fn stdio_rejects_worker_disk_budget_before_starting_a_worker() {
    let fixture = Fixture::new();
    let mut child = Command::new(env!("CARGO_BIN_EXE_vectra-chat"))
        .arg("serve")
        .env(
            "VECTRA_SUPERCHARGE_BIN",
            fixture.root.join("must-not-launch"),
        )
        .env("VECTRA_CHAT_DB", fixture.root.join("state.sqlite3"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let request = serde_json::json!({
        "id": "too-large", "method":"job.run",
        "params": {"agent":"default", "thread":"disk", "job":"budget",
            "workspace": fixture.root, "brief":"test",
            "diskBytesNeeded": u64::MAX}
    });
    writeln!(child.stdin.take().unwrap(), "{request}").unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let response: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(response["id"], "too-large");
    assert!(
        response["error"]
            .as_str()
            .unwrap()
            .contains("Insufficient local disk")
    );
    assert!(!fixture.root.join("state.sqlite3").exists());
}

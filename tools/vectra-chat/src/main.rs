mod browser;
mod history;
mod images;
mod service;
mod workers;
mod workspace;

use serde_json::{Value, json};
use std::{
    env,
    ffi::{OsStr, OsString},
    fs::File,
    io::{self, BufRead, BufReader, IsTerminal, Read, Write},
    process::{Child, ChildStdin, Command, ExitCode, Stdio},
    sync::mpsc::{Receiver, sync_channel},
    thread,
    time::{Duration, Instant},
};

const MAX_FRAME: usize = 1024 * 1024;
const RPC_TIMEOUT: Duration = Duration::from_secs(12);
const CHAT_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_PROMPT_BYTES: usize = 32 * 1024;
const MAX_SYSTEM_PROMPT_BYTES: usize = 16 * 1024;
const USAGE: &str = "\
Vectra Chat — use the model and sign-in already configured in Supercharge.

  vectra-chat status                      Check the model and bridge; no model reply
  vectra-chat setup                       Sign in through Supercharge itself
  vectra-chat chat <message...|->          One reply, no saved thread
  vectra-chat chat --system-file <file> <message...|->  Use custom system instructions
  vectra-chat repl [agent] [thread]        Open an interactive, saved conversation
  vectra-chat talk <agent> <thread> <message|->       Continue a saved conversation
  vectra-chat profile <agent> [system-file]            Create or update a profile
  vectra-chat profiles                    List saved profiles
  vectra-chat recall <agent> <thread> <query>         Look up older messages
  vectra-chat work <agent> <thread> <job> <workspace> <brief>  Start an explicit worker
  vectra-chat jobs <agent> <thread>        List workers for the conversation
  vectra-chat image-context <manifest>     Plan the four-image context window
  vectra-chat workspace-info <path>        Check workspace disk headroom
  vectra-chat serve                       Local JSON Lines integration
  vectra-chat --version                   Print the CLI version

Use - to read a message from stdin instead of putting it in shell history.
Environment overrides: VECTRA_SUPERCHARGE_BIN, VECTRA_CHAT_DB.";

struct Supercharge {
    child: Child,
    input: ChildStdin,
    frames: Receiver<Value>,
}

impl Supercharge {
    fn start(binary: &OsStr) -> Result<Self, &'static str> {
        Self::spawn(binary, true)
    }

    #[allow(
        clippy::disallowed_methods,
        reason = "The client owns and reaps its child; workers start in their own process group."
    )]
    fn spawn(binary: &OsStr, model_only: bool) -> Result<Self, &'static str> {
        let mut command = Command::new(binary);
        command
            .args(["--no-auto-update", "agent", "--no-leader", "stdio"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if model_only {
            command.env("SUPERCHARGE_VECTRA_MODEL_ONLY", "1");
        } else {
            command.env_remove("SUPERCHARGE_VECTRA_MODEL_ONLY");
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(
            |_| "Could not start Supercharge. Install it or set VECTRA_SUPERCHARGE_BIN.",
        )?;
        let input = child.stdin.take().expect("stdin was piped");
        let stdout = child.stdout.take().expect("stdout was piped");
        let (send, frames) = sync_channel(4);
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                let read = reader
                    .by_ref()
                    .take((MAX_FRAME + 1) as u64)
                    .read_until(b'\n', &mut line);
                match read {
                    Ok(0) | Err(_) => break,
                    Ok(size) if size > MAX_FRAME => break,
                    Ok(_) => {
                        if let Ok(frame) = serde_json::from_slice(&line)
                            && send.send(frame).is_err()
                        {
                            break;
                        }
                    }
                }
            }
        });
        Ok(Self {
            child,
            input,
            frames,
        })
    }

    fn request(&mut self, id: u64, method: &str, params: Value) -> Result<Value, &'static str> {
        self.request_with_timeout(id, method, params, RPC_TIMEOUT)
    }

    fn request_with_timeout(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, &'static str> {
        let frame = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        writeln!(self.input, "{frame}")
            .and_then(|_| self.input.flush())
            .map_err(|_| "Supercharge did not accept the local ACP request.")?;
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline
                .checked_duration_since(Instant::now())
                .ok_or("Supercharge did not respond in time.")?;
            let frame = self.frames.recv_timeout(remaining).map_err(|e| match e {
                std::sync::mpsc::RecvTimeoutError::Timeout => {
                    "Supercharge did not respond in time."
                }
                std::sync::mpsc::RecvTimeoutError::Disconnected => {
                    "Supercharge closed its ACP connection."
                }
            })?;
            if let Some(method) = frame.get("method").and_then(Value::as_str) {
                if let Some(rpc_id) = frame.get("id") {
                    let reply = if method == "session/request_permission" {
                        json!({"jsonrpc":"2.0","id":rpc_id,"result":{"outcome":{"outcome":"cancelled"}}})
                    } else {
                        json!({"jsonrpc":"2.0","id":rpc_id,"error":{"code":-32601,"message":"Unsupported client method"}})
                    };
                    writeln!(self.input, "{reply}")
                        .and_then(|_| self.input.flush())
                        .map_err(|_| "Supercharge closed its ACP connection.")?;
                }
                continue;
            }
            if frame.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = frame.get("error") {
                // ACP error data can contain provider URLs or credential details.
                // Report only the protocol code so a failed bridge stays diagnosable
                // without copying secrets or provider output into the terminal.
                return Err(match error.get("code").and_then(Value::as_i64) {
                    Some(-32601) => "Supercharge does not recognize the Vectra chat bridge method.",
                    Some(-32602) => "Supercharge rejected the Vectra chat request parameters.",
                    Some(-32002) => "Supercharge requires provider setup before Vectra chat.",
                    _ => "Supercharge rejected the local ACP request (provider details omitted).",
                });
            }
            return frame
                .get("result")
                .cloned()
                .ok_or("Supercharge returned no ACP result.");
        }
    }
}

impl Drop for Supercharge {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Ok(pid) = i32::try_from(self.child.id()) {
            // SAFETY: the child was spawned into its own group with PGID
            // equal to its PID. It has not yet been reaped by this process.
            unsafe { libc::kill(-pid, libc::SIGKILL) };
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// Publish an allowlisted projection, never the raw provider response, endpoint,
// environment, config file, or auth method metadata.
fn status_snapshot(initialized: &Value, models: &Value) -> Result<Value, &'static str> {
    if initialized.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
        return Err("This Supercharge build did not negotiate ACP v1.");
    }
    if models.get("error").is_some_and(|error| !error.is_null()) {
        return Err("Supercharge could not list models. Use its setup flow and retry.");
    }
    let models = models
        .get("result")
        .filter(|v| v.is_object())
        .unwrap_or(models);
    let current_model = models
        .get("currentModelId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 200 && !s.chars().any(char::is_control));
    let available_models = models
        .get("availableModels")
        .and_then(Value::as_array)
        .ok_or("Supercharge returned an unsupported model catalog response.")?;
    Ok(json!({
        "modelSource": "supercharge",
        "currentModel": current_model,
        "availableModelCount": available_models.len(),
        "authMethodCount": initialized.get("authMethods").and_then(Value::as_array).map(Vec::len),
        "credentialStatus": "not_verified",
        "chatBridgeVersion": initialized.pointer("/_meta/vectraChatModelOnlyVersion").and_then(Value::as_u64)
    }))
}

fn initialize<R: Transport>(client: &mut R) -> Result<Value, &'static str> {
    let initialized = client.call(1, "initialize", json!({
        "protocolVersion": 1,
        "clientInfo": {"name": "vectra-chat", "version": env!("CARGO_PKG_VERSION")},
        "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        "_meta": {"clientType": "headless", "startupHints": {"nonInteractive": true, "skipGitStatus": true, "skipProjectLayout": true}}
    }), RPC_TIMEOUT)?;
    if initialized.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
        return Err("This Supercharge build did not negotiate ACP v1.");
    }
    Ok(initialized)
}

fn probe(binary: &OsStr) -> Result<Value, &'static str> {
    let mut client = Supercharge::start(binary)?;
    let initialized = initialize(&mut client)?;
    let models = client.request(2, "_x.ai/models/list", json!({}))?;
    status_snapshot(&initialized, &models)
}

trait Transport {
    fn call(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, &'static str>;
}

impl Transport for Supercharge {
    fn call(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, &'static str> {
        self.request_with_timeout(id, method, params, timeout)
    }
}

// Never fall back to session/new, session/prompt, or the coding CLI. The
// explicitly advertised extension uses Supercharge's native model client.
fn model_only_chat<R: Transport>(
    client: &mut R,
    input: &str,
    system: Option<&str>,
) -> Result<String, &'static str> {
    if input.trim().is_empty() {
        return Err("Enter a chat message.");
    }
    if input.len() > MAX_PROMPT_BYTES {
        return Err("The chat message is too large for this prototype.");
    }
    if system.is_some_and(|s| s.len() > MAX_SYSTEM_PROMPT_BYTES || s.trim().is_empty()) {
        return Err("The system prompt file is empty or too large.");
    }
    let mut messages = Vec::with_capacity(1);
    if let Some(system) = system {
        messages.push(json!({"role":"system","content":system}));
    }
    send_model_only(client, messages, input, None)
}

fn send_model_only<R: Transport>(
    client: &mut R,
    mut messages: Vec<Value>,
    input: &str,
    model: Option<&str>,
) -> Result<String, &'static str> {
    if input.trim().is_empty() || input.len() > MAX_PROMPT_BYTES {
        return Err("Enter a chat message within the prototype size limit.");
    }
    if model.is_some_and(|model| {
        model.trim().is_empty() || model.len() > 200 || model.chars().any(char::is_control)
    }) {
        return Err("The selected model ID is invalid.");
    }
    let initialized = initialize(client)?;
    if initialized
        .pointer("/_meta/vectraChatModelOnlyVersion")
        .and_then(Value::as_u64)
        != Some(1)
    {
        return Err("This Supercharge build does not expose the Vectra model-only chat bridge.");
    }

    messages.push(json!({"role":"user","content":input}));
    let mut params = json!({"messages":messages});
    if let Some(model) = model {
        params["model"] = json!(model);
    }
    let result = client.call(
        2,
        "_vectra/chat/complete",
        params,
        CHAT_TIMEOUT,
    )?;
    result
        .get("text")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
        .map(str::to_owned)
        .ok_or("Supercharge returned no chat text.")
}

fn setup(binary: &OsStr) -> Result<(), &'static str> {
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Err(
            "Run vectra-chat setup in a terminal to use Supercharge's interactive sign-in.",
        );
    }
    let status = Command::new(binary)
        .args(["--no-auto-update", "login"])
        .status()
        .map_err(|_| "Could not open Supercharge's setup flow.")?;
    if !status.success() {
        return Err("Supercharge setup did not finish.");
    }
    Ok(())
}

fn system_prompt(path: &OsStr) -> Result<String, &'static str> {
    let mut text = String::new();
    File::open(path)
        .and_then(|file| {
            file.take((MAX_SYSTEM_PROMPT_BYTES + 1) as u64)
                .read_to_string(&mut text)
        })
        .map_err(|_| "Could not read the UTF-8 system prompt file.")?;
    if text.trim().is_empty() || text.len() > MAX_SYSTEM_PROMPT_BYTES {
        return Err("The system prompt file is empty or too large.");
    }
    Ok(text)
}

fn bounded_input(mut reader: impl Read) -> Result<String, &'static str> {
    let mut text = String::new();
    reader
        .by_ref()
        .take((MAX_PROMPT_BYTES + 1) as u64)
        .read_to_string(&mut text)
        .map_err(|_| "Could not read a UTF-8 chat message.")?;
    if text.len() > MAX_PROMPT_BYTES {
        return Err("The chat message is too large for this prototype.");
    }
    Ok(text.trim_end_matches(['\r', '\n']).to_owned())
}

fn argument_message(message: &OsStr) -> Result<String, &'static str> {
    if message == "-" {
        return bounded_input(io::stdin().lock());
    }
    message
        .to_str()
        .map(str::to_owned)
        .ok_or("The chat message must be UTF-8.")
}

fn argument_message_words(words: &[OsString]) -> Result<String, &'static str> {
    if words.len() == 1 {
        return argument_message(&words[0]);
    }
    if words.is_empty() {
        return Err("Enter a chat message.");
    }
    words
        .iter()
        .map(|word| word.to_str().ok_or("The chat message must be UTF-8."))
        .collect::<Result<Vec<_>, _>>()
        .map(|words| words.join(" "))
}

fn talk_once(
    binary: &OsStr,
    store: &mut history::Store,
    agent: &str,
    thread: &str,
    input: &str,
) -> Result<String, &'static str> {
    let snapshot = store.snapshot_for(agent, thread, input)?;
    let reply = send_model_only(
        &mut Supercharge::start(binary)?,
        snapshot.messages.clone(),
        input,
        None,
    )?;
    store.append(agent, thread, &snapshot, input, &reply)?;
    Ok(reply)
}

fn repl(binary: &OsStr, agent: &str, thread: &str) -> Result<(), &'static str> {
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Err(
            "Use a terminal for repl, or pipe text to vectra-chat talk <agent> <thread> -.",
        );
    }
    let mut store = history::Store::open()?;
    store.snapshot_for(agent, thread, "")?;
    let mut stdin = io::BufReader::new(io::stdin().lock());
    let mut stdout = io::stdout().lock();
    let mut raw = Vec::new();
    eprintln!("Vectra Chat · {agent}/{thread} · /exit to leave");
    loop {
        eprint!("vectra> ");
        io::stderr()
            .flush()
            .map_err(|_| "Could not write the prompt.")?;
        raw.clear();
        let count = stdin
            .by_ref()
            .take((MAX_PROMPT_BYTES + 2) as u64)
            .read_until(b'\n', &mut raw)
            .map_err(|_| "Could not read the next line.")?;
        if count == 0 {
            return Ok(());
        }
        if raw.last() != Some(&b'\n') && count > MAX_PROMPT_BYTES {
            return Err("The chat line is too large. No message was sent.");
        }
        let input = match bounded_input(raw.as_slice()) {
            Ok(input) => input,
            Err(error) => {
                eprintln!("{error}");
                continue;
            }
        };
        match input.trim() {
            "/exit" | "/quit" => return Ok(()),
            "" => continue,
            _ => {}
        }
        match talk_once(binary, &mut store, agent, thread, &input) {
            Ok(reply) => writeln!(stdout, "{reply}")
                .and_then(|_| stdout.flush())
                .map_err(|_| "Could not write the chat reply.")?,
            Err(error) => eprintln!("{error}"),
        }
    }
}

fn run() -> Result<(), &'static str> {
    let binary =
        env::var_os("VECTRA_SUPERCHARGE_BIN").unwrap_or_else(|| OsString::from("supercharge"));
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [arg] if arg == "status" => println!("{}", probe(&binary)?),
        [arg] if arg == "setup" || arg == "auth" => setup(&binary)?,
        [arg] if arg == "--version" || arg == "-V" => {
            println!("vectra-chat {}", env!("CARGO_PKG_VERSION"))
        }
        [arg] if arg == "repl" => repl(&binary, "default", "main")?,
        [arg, agent] if arg == "repl" => repl(
            &binary,
            agent.to_str().ok_or("Agent ID must be UTF-8.")?,
            "main",
        )?,
        [arg, agent, thread] if arg == "repl" => repl(
            &binary,
            agent.to_str().ok_or("Agent ID must be UTF-8.")?,
            thread.to_str().ok_or("Thread ID must be UTF-8.")?,
        )?,
        [arg, words @ ..] if arg == "chat" => {
            let (input, system) = if words.first().is_some_and(|word| word == "--system-file") {
                if words.len() < 3 {
                    return Err("Usage: vectra-chat chat --system-file <file> <message|->");
                }
                let prompt = system_prompt(&words[1])?;
                (argument_message_words(&words[2..])?, Some(prompt))
            } else {
                (argument_message_words(words)?, None)
            };
            println!("{}", model_only_chat(&mut Supercharge::start(&binary)?, &input, system.as_deref())?);
        }
        [arg] if arg == "profiles" => {
            for id in history::Store::open()?.profiles()? {
                println!("{id}");
            }
        }
        [arg, id] if arg == "profile" => {
            let id = id.to_str().ok_or("Agent ID must be UTF-8.")?;
            history::Store::open()?.set_profile(id, "")?;
            println!("Saved {id}.");
        }
        [arg, id, path] if arg == "profile" => {
            let id = id.to_str().ok_or("Agent ID must be UTF-8.")?;
            let system = system_prompt(path)?;
            history::Store::open()?.set_profile(id, &system)?;
            println!("Saved {id}.");
        }
        [arg, agent, thread, message] if arg == "talk" => {
            let agent = agent.to_str().ok_or("Agent ID must be UTF-8.")?;
            let thread = thread.to_str().ok_or("Thread ID must be UTF-8.")?;
            let input = argument_message(message)?;
            let mut store = history::Store::open()?;
            println!("{}", talk_once(&binary, &mut store, agent, thread, &input)?);
        }
        [arg, agent, thread, query] if arg == "recall" => {
            let agent = agent.to_str().ok_or("Agent ID must be UTF-8.")?;
            let thread = thread.to_str().ok_or("Thread ID must be UTF-8.")?;
            let query = query.to_str().ok_or("Search query must be UTF-8.")?;
            let matches = history::Store::open()?.recall(agent, thread, query)?;
            println!("{}", json!(matches));
        }
        [arg, path] if arg == "image-context" => {
            let mut raw = Vec::new();
            File::open(path)
                .and_then(|file| {
                    file.take(images::MAX_MANIFEST_BYTES + 1)
                        .read_to_end(&mut raw)
                })
                .map_err(|_| "Could not read the image manifest.")?;
            if raw.len() as u64 > images::MAX_MANIFEST_BYTES {
                return Err("The image manifest is too large.");
            }
            let parsed =
                serde_json::from_slice(&raw).map_err(|_| "Invalid image manifest JSON.")?;
            println!("{}", images::plan(&parsed)?);
        }
        [arg, agent, thread, job, workspace, brief] if arg == "work" => {
            let agent = agent.to_str().ok_or("Agent ID must be UTF-8.")?;
            let thread = thread.to_str().ok_or("Thread ID must be UTF-8.")?;
            let job = job.to_str().ok_or("Job ID must be UTF-8.")?;
            let brief = brief.to_str().ok_or("Brief must be UTF-8.")?;
            let mut store = history::Store::open()?;
            let outcome = workers::run(&binary, &mut store, agent, thread, job, workspace, brief)?;
            println!("{outcome}");
        }
        [arg, agent, thread] if arg == "jobs" => {
            let agent = agent.to_str().ok_or("Agent ID must be UTF-8.")?;
            let thread = thread.to_str().ok_or("Thread ID must be UTF-8.")?;
            println!("{}", json!(history::Store::open()?.jobs(agent, thread)?));
        }
        [arg, path] if arg == "workspace-info" => println!("{}", workspace::info(path)?),
        [arg] if arg == "serve" => service::serve(binary)?,
        [] => println!("{USAGE}"),
        [arg] if arg == "--help" || arg == "-h" => println!("{USAGE}"),
        _ => return Err(USAGE),
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_only_public_fields_and_does_not_claim_auth() {
        let status = status_snapshot(
            &json!({"protocolVersion":1,"authMethods":[{"id":"provider","token":"test-secret"}]}),
            &json!({"result":{"currentModelId":"picked-in-supercharge","availableModels":[{"modelId":"picked-in-supercharge","apiKey":"other-secret"}]}}),
        )
        .unwrap();
        assert_eq!(
            status,
            json!({"modelSource":"supercharge","currentModel":"picked-in-supercharge",
                "availableModelCount":1,"authMethodCount":1,"credentialStatus":"not_verified","chatBridgeVersion":null})
        );
    }

    #[test]
    fn stdin_messages_preserve_inner_lines_and_reject_invalid_or_oversized_data() {
        assert_eq!(
            bounded_input(&b"hello\nworld\r\n"[..]).unwrap(),
            "hello\nworld"
        );
        assert!(bounded_input(&[0xff][..]).is_err());
        assert!(bounded_input(vec![b'a'; MAX_PROMPT_BYTES + 1].as_slice()).is_err());
    }

    #[test]
    fn chat_arguments_preserve_quoted_text_and_join_unquoted_words() {
        assert_eq!(
            argument_message_words(&[OsString::from("hello"), OsString::from("there!!")])
                .unwrap(),
            "hello there!!"
        );
        assert_eq!(
            argument_message_words(&[OsString::from("hello there!!")]).unwrap(),
            "hello there!!"
        );
        assert!(argument_message_words(&[]).is_err());
    }

    #[test]
    fn rejects_protocol_mismatch_and_missing_catalog() {
        assert!(status_snapshot(&json!({"protocolVersion":2}), &json!({})).is_err());
        assert!(status_snapshot(&json!({"protocolVersion":1}), &json!({})).is_err());
        assert!(
            status_snapshot(
                &json!({"protocolVersion":1}),
                &json!({"error":{"message":"secret"}})
            )
            .is_err()
        );
    }
    struct FakeTransport {
        supports_chat: bool,
        called: Vec<(String, Value)>,
    }

    impl Transport for FakeTransport {
        fn call(
            &mut self,
            _: u64,
            method: &str,
            params: Value,
            _: Duration,
        ) -> Result<Value, &'static str> {
            self.called.push((method.to_owned(), params));
            match method {
                "initialize" if self.supports_chat => Ok(json!({
                    "protocolVersion": 1, "_meta": {"vectraChatModelOnlyVersion": 1}
                })),
                "initialize" => Ok(json!({"protocolVersion": 1})),
                "_vectra/chat/complete" if self.supports_chat => Ok(json!({"text":"Hello!"})),
                _ => panic!("unexpected ACP call: {method}"),
            }
        }
    }

    #[test]
    fn model_only_chat_uses_one_chat_request_without_creating_a_worker_session() {
        let mut bridge = FakeTransport {
            supports_chat: true,
            called: Vec::new(),
        };
        assert_eq!(model_only_chat(&mut bridge, "hey", None).unwrap(), "Hello!");
        assert_eq!(bridge.called.len(), 2);
        assert_eq!(bridge.called[0].0, "initialize");
        assert_eq!(
            bridge.called[1],
            (
                "_vectra/chat/complete".to_owned(),
                json!({"messages":[{"role":"user","content":"hey"}]})
            )
        );
    }

    #[test]
    fn model_override_is_forwarded_as_an_id_without_provider_credentials() {
        let mut bridge = FakeTransport {
            supports_chat: true,
            called: Vec::new(),
        };
        assert_eq!(
            send_model_only(&mut bridge, Vec::new(), "hey", Some("provider/model-id")).unwrap(),
            "Hello!"
        );
        assert_eq!(
            bridge.called[1].1,
            json!({"messages":[{"role":"user","content":"hey"}],"model":"provider/model-id"})
        );
        let mut invalid = FakeTransport {
            supports_chat: true,
            called: Vec::new(),
        };
        assert!(send_model_only(&mut invalid, Vec::new(), "hey", Some("bad\nmodel")).is_err());
        assert!(invalid.called.is_empty());
    }

    #[test]
    fn unsupported_build_never_receives_the_prompt() {
        let mut bridge = FakeTransport {
            supports_chat: false,
            called: Vec::new(),
        };
        assert!(model_only_chat(&mut bridge, "do not send this", None).is_err());
        assert_eq!(bridge.called.len(), 1);
        assert_eq!(bridge.called[0].0, "initialize");
    }

    #[test]
    fn invalid_input_never_calls_the_bridge() {
        let mut bridge = FakeTransport {
            supports_chat: true,
            called: Vec::new(),
        };
        assert!(model_only_chat(&mut bridge, " ", None).is_err());
        assert!(model_only_chat(&mut bridge, &"a".repeat(MAX_PROMPT_BYTES + 1), None).is_err());
        assert!(bridge.called.is_empty());
    }
    #[test]
    fn system_prompt_is_sent_as_a_separate_first_message() {
        let mut bridge = FakeTransport {
            supports_chat: true,
            called: Vec::new(),
        };
        assert_eq!(
            model_only_chat(&mut bridge, "hey", Some("Reply tersely.")).unwrap(),
            "Hello!"
        );
        assert_eq!(
            bridge.called[1].1,
            json!({"messages":[
                {"role":"system","content":"Reply tersely."}, {"role":"user","content":"hey"}
            ]})
        );
    }
}

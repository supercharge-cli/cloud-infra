//! Explicit local worker runs. Chat profiles do not execute tools implicitly.
use std::{
    ffi::OsStr,
    io::Write,
    time::{Duration, Instant},
};

use serde_json::{Value, json};

use crate::{MAX_PROMPT_BYTES, Supercharge, Transport, history::Store, initialize};

const WORKER_TIMEOUT: Duration = Duration::from_secs(600);
const WORKER_SETUP_TIMEOUT: Duration = Duration::from_secs(40);
const MAX_WORKER_TEXT: usize = 24 * 1024;
const STOPPED_FOR_PERMISSION: &str =
    "Supercharge requested permission. The worker stopped without approving it.";

fn asks_first(options: &Value) -> bool {
    options
        .get("configOptions")
        .and_then(Value::as_array)
        .is_some_and(|options| {
            options.iter().any(|option| {
                option.get("id").and_then(Value::as_str) == Some("permission_mode")
                    && option.get("currentValue").and_then(Value::as_str) == Some("ask")
            })
        })
}

fn prepare_worker<T: Transport>(worker: &mut T, workspace: &str) -> Result<String, &'static str> {
    initialize(worker)?;
    let session = worker.call(
        2,
        "session/new",
        json!({
            "cwd":workspace, "mcpServers":[],
            "_meta":{"sessionKind":"headless","yoloMode":false}
        }),
        WORKER_SETUP_TIMEOUT,
    )?;
    let id = session
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or("Supercharge did not provide a worker session ID.")?;
    let options = worker.call(
        3,
        "session/set_config_option",
        json!({
            "sessionId":id,"configId":"permission_mode","value":"ask"
        }),
        WORKER_SETUP_TIMEOUT,
    )?;
    if !asks_first(&options) {
        return Err("Supercharge did not confirm ask mode. No job prompt was sent.");
    }
    Ok(id.to_owned())
}

fn write_frame(worker: &mut Supercharge, frame: Value) -> Result<(), &'static str> {
    writeln!(worker.input, "{frame}")
        .and_then(|_| worker.input.flush())
        .map_err(|_| "Supercharge did not accept the worker request.")
}

// Keep progress out of stdout. Use text chunks only to assemble the eventual
// result; tool traces, private reasoning, and routine updates aren't surfaced.
fn quiet_reply(worker: &mut Supercharge, id: &str, brief: &str) -> Result<String, &'static str> {
    write_frame(
        worker,
        json!({"jsonrpc":"2.0","id":4,"method":"session/prompt","params":{
            "sessionId":id,"prompt":[{"type":"text","text":brief}]
        }}),
    )?;
    let deadline = Instant::now() + WORKER_TIMEOUT;
    let mut text = String::new();
    let mut clipped = false;
    loop {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or("The worker timed out. Inspect its workspace before retrying.")?;
        let frame = worker
            .frames
            .recv_timeout(remaining)
            .map_err(|error| match error {
                std::sync::mpsc::RecvTimeoutError::Timeout => {
                    "The worker timed out. Inspect its workspace before retrying."
                }
                std::sync::mpsc::RecvTimeoutError::Disconnected => {
                    "The worker disconnected. Inspect its workspace before retrying."
                }
            })?;
        if let Some(method) = frame.get("method").and_then(Value::as_str) {
            if let Some(rpc_id) = frame.get("id") {
                if method == "session/request_permission" {
                    write_frame(
                        worker,
                        json!({"jsonrpc":"2.0","id":rpc_id,"result":{"outcome":{"outcome":"cancelled"}}}),
                    )?;
                    let _ = write_frame(
                        worker,
                        json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":id}}),
                    );
                    return Err(STOPPED_FOR_PERMISSION);
                }
                // No reverse filesystem or terminal APIs are provided by Vectra.
                write_frame(
                    worker,
                    json!({"jsonrpc":"2.0","id":rpc_id,"error":{"code":-32601,"message":"Unsupported client method"}}),
                )?;
                continue;
            }
            if method == "session/update"
                && frame.pointer("/params/sessionId").and_then(Value::as_str) == Some(id)
                && frame
                    .pointer("/params/update/sessionUpdate")
                    .and_then(Value::as_str)
                    == Some("agent_message_chunk")
                && let Some(chunk) = frame
                    .pointer("/params/update/content/text")
                    .and_then(Value::as_str)
            {
                let used = text.len();
                for ch in chunk.chars() {
                    if text.len() + ch.len_utf8() > MAX_WORKER_TEXT {
                        clipped = true;
                        break;
                    }
                    text.push(ch);
                }
                if text.len() - used < chunk.len() {
                    clipped = true;
                }
            }
            continue;
        }
        if frame.get("id").and_then(Value::as_u64) != Some(4) {
            continue;
        }
        if frame.pointer("/result/stopReason").and_then(Value::as_str) != Some("end_turn") {
            return Err(
                "The worker did not finish normally. Inspect its workspace before retrying.",
            );
        }
        if clipped {
            text.push_str("\n[Worker output truncated.]");
        }
        if text.trim().is_empty() {
            text = "Worker finished without a text summary. Inspect the workspace for changes."
                .to_owned();
        }
        return Ok(text);
    }
}

pub(crate) fn run(
    binary: &OsStr,
    store: &mut Store,
    agent: &str,
    thread: &str,
    job: &str,
    workspace: &OsStr,
    brief: &str,
) -> Result<Value, &'static str> {
    if brief.trim().is_empty() || brief.len() > MAX_PROMPT_BYTES {
        return Err("Enter a worker brief within the prototype size limit.");
    }
    let path =
        dunce::canonicalize(workspace).map_err(|_| "Could not resolve the worker workspace.")?;
    if !path.is_dir() || path.parent().is_none() {
        return Err("Choose a specific worker workspace directory, not the filesystem root.");
    }
    let workspace = path
        .to_str()
        .ok_or("Worker workspace path must be UTF-8.")?;
    store.begin_job(agent, thread, job, workspace)?;
    let result = (|| {
        let mut worker = Supercharge::spawn(binary, false)?;
        let session_id = prepare_worker(&mut worker, workspace)?;
        store.attach_worker(job, &session_id)?;
        quiet_reply(&mut worker, &session_id, brief)
    })();
    match result {
        Ok(text) => store.finish_job(job, "completed", &text),
        Err(STOPPED_FOR_PERMISSION) => store.finish_job(job, "blocked", STOPPED_FOR_PERMISSION),
        Err(error) => store.finish_job(job, "failed", error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake {
        ask: bool,
        calls: Vec<(String, Value)>,
    }

    impl Transport for Fake {
        fn call(
            &mut self,
            _: u64,
            method: &str,
            params: Value,
            _: Duration,
        ) -> Result<Value, &'static str> {
            self.calls.push((method.to_owned(), params));
            match method {
                "initialize" => Ok(json!({"protocolVersion":1})),
                "session/new" => Ok(json!({"sessionId":"worker-1"})),
                "session/set_config_option" => Ok(json!({"configOptions":[{
                    "id":"permission_mode","currentValue":if self.ask { "ask" } else { "always-approve" }
                }]})),
                _ => panic!("unexpected method"),
            }
        }
    }

    #[test]
    fn creates_separate_coding_session_and_verifies_ask_mode() {
        let mut fake = Fake {
            ask: true,
            calls: Vec::new(),
        };
        assert_eq!(prepare_worker(&mut fake, "/workspace").unwrap(), "worker-1");
        assert_eq!(fake.calls[1].1["_meta"]["yoloMode"], false);
        assert_eq!(fake.calls[2].1["value"], "ask");
    }

    #[test]
    fn refuses_to_prompt_a_worker_that_does_not_confirm_ask_mode() {
        let mut fake = Fake {
            ask: false,
            calls: Vec::new(),
        };
        assert!(prepare_worker(&mut fake, "/workspace").is_err());
        assert_eq!(fake.calls.len(), 3);
    }
}

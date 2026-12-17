//! A local, bounded, stdio-only adapter. No public listener or credentials in
//! responses. Chat and coding jobs use separate slots so chat stays responsive.
use std::{
    collections::HashSet,
    ffi::{OsStr, OsString},
    io::{self, BufRead, Read, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
};

use serde_json::{Value, json};

use crate::{Supercharge, browser, history::Store, images, send_model_only, workers, workspace};

const MAX_REQUEST_BYTES: u64 = 2 * 1024 * 1024;
const CHAT_SLOTS: usize = 2;
const JOB_SLOTS: usize = 2;
const MAX_SYSTEM_BYTES: usize = 16 * 1024;
type ResultValue = Result<Value, &'static str>;
type Output = Arc<Mutex<io::Stdout>>;
type ThreadKey = (String, String);
type ChatThreads = Arc<Mutex<HashSet<ThreadKey>>>;

// Prevent duplicate provider work and out-of-order writes for one conversation.
struct ThreadSlot {
    active: ChatThreads,
    key: ThreadKey,
}

impl ThreadSlot {
    fn acquire(active: &ChatThreads, params: &Value) -> Result<Self, &'static str> {
        let key = (
            arg(params, "agent")?.to_owned(),
            arg(params, "thread")?.to_owned(),
        );
        let mut threads = active.lock().map_err(|_| "Chat queue is unavailable.")?;
        if !threads.insert(key.clone()) {
            return Err("A chat reply is already running for this thread.");
        }
        Ok(Self {
            active: active.clone(),
            key,
        })
    }
}

impl Drop for ThreadSlot {
    fn drop(&mut self) {
        if let Ok(mut threads) = self.active.lock() {
            threads.remove(&self.key);
        }
    }
}

struct Slot(Arc<AtomicUsize>);

impl Slot {
    fn acquire(counter: &Arc<AtomicUsize>, limit: usize) -> Option<Self> {
        counter
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < limit).then_some(n + 1)
            })
            .ok()?;
        Some(Self(counter.clone()))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

fn arg<'a>(params: &'a Value, key: &str) -> Result<&'a str, &'static str> {
    params
        .get(key)
        .and_then(Value::as_str)
        .ok_or("Missing or invalid request parameter.")
}

fn response(output: &Output, id: Value, result: ResultValue) {
    let frame = match result {
        Ok(value) => json!({"id":id,"result":value}),
        Err(message) => json!({"id":id,"error":message}),
    };
    if let Ok(mut stream) = output.lock() {
        let _ = writeln!(stream, "{frame}").and_then(|_| stream.flush());
    }
}

fn handle(binary: &OsStr, method: &str, params: &Value) -> ResultValue {
    match method {
        "profile.list" => Ok(json!(Store::open()?.profiles()?)),
        "profile.set" => {
            let agent = arg(params, "agent")?;
            let system = arg(params, "system")?;
            if system.len() > MAX_SYSTEM_BYTES {
                return Err("The system prompt is too large.");
            }
            Store::open()?.set_profile(agent, system)?;
            Ok(json!({"agent":agent,"saved":true}))
        }
        "chat.send" => {
            let agent = arg(params, "agent")?;
            let thread = arg(params, "thread")?;
            let input = arg(params, "message")?;
            let model = params.get("model").and_then(Value::as_str);
            if model.is_some_and(|model| model.trim().is_empty() || model.len() > 200 || model.chars().any(char::is_control)) {
                return Err("The selected model ID is invalid.");
            }
            let mut store = Store::open()?;
            let snapshot = store.snapshot_for(agent, thread, input)?;
            let text = send_model_only(
                &mut Supercharge::start(binary)?,
                snapshot.messages.clone(),
                input,
                model,
            )?;
            // Worker evidence is transient. Keep the supervisor's answer searchable
            // without recording worker narration as a new user instruction.
            let review = params.get("workerReview").and_then(Value::as_bool) == Some(true);
            let dispatch = text.trim() == "VECTRA_DISPATCH_SUPERCHARGE_V1";
            if review && dispatch {
                return Err("A worker review cannot dispatch another job.");
            }
            // Browser steps run in the host. Keep their page data bounded and
            // out of the person's voice, and never store raw action JSON.
            let browser_step = params.get("browserStep").and_then(Value::as_bool) == Some(true);
            let browser_request = browser::is_step(&text);
            if review && browser_request {
                return Err("A worker review cannot drive the browser.");
            }
            let observation;
            let saved_input = if review {
                "[Workspace job report]"
            } else if browser_step {
                observation = browser::observation_record(input);
                &observation
            } else {
                input
            };
            let step;
            let saved_reply = if dispatch {
                "[Workspace job requested]"
            } else if browser_request {
                step = browser::step_record(&text);
                &step
            } else {
                &text
            };
            store.append(agent, thread, &snapshot, saved_input, saved_reply)?;
            Ok(json!({"text":text}))
        }
        "job.run" => {
            let path = OsStr::new(arg(params, "workspace")?);
            if let Some(expected) = params.get("diskBytesNeeded") {
                let expected = expected
                    .as_u64()
                    .ok_or("diskBytesNeeded must be a nonnegative integer.")?;
                workspace::require_budget(path, expected)?;
            }
            workers::run(
                binary,
                &mut Store::open()?,
                arg(params, "agent")?,
                arg(params, "thread")?,
                arg(params, "job")?,
                path,
                arg(params, "brief")?,
            )
        }
        "job.list" => Ok(json!(
            Store::open()?.jobs(arg(params, "agent")?, arg(params, "thread")?)?
        )),
        "chat.recall" => Ok(json!(Store::open()?.recall(
            arg(params, "agent")?,
            arg(params, "thread")?,
            arg(params, "query")?
        )?)),
        "image.context" => images::plan(params),
        "workspace.info" => workspace::info(OsStr::new(arg(params, "path")?)),
        _ => Err("Unknown local Vectra method."),
    }
}

pub(crate) fn serve(binary: OsString) -> Result<(), &'static str> {
    let output = Arc::new(Mutex::new(io::stdout()));
    let chat_count = Arc::new(AtomicUsize::new(0));
    let chat_threads = ChatThreads::default();
    let job_count = Arc::new(AtomicUsize::new(0));
    let mut active = Vec::<thread::JoinHandle<()>>::new();
    let stdin = io::stdin();
    let mut input = stdin.lock();
    let mut line = Vec::new();
    loop {
        let mut i = 0;
        while i < active.len() {
            if active[i].is_finished() {
                let _ = active.swap_remove(i).join();
            } else {
                i += 1;
            }
        }
        line.clear();
        let read = input
            .by_ref()
            .take(MAX_REQUEST_BYTES + 1)
            .read_until(b'\n', &mut line)
            .map_err(|_| "Could not read the local request.")?;
        if read == 0 {
            break;
        }
        if read as u64 > MAX_REQUEST_BYTES {
            response(
                &output,
                Value::Null,
                Err("Local request exceeded the frame limit."),
            );
            break;
        }
        let Ok(request) = serde_json::from_slice::<Value>(&line) else {
            response(&output, Value::Null, Err("Invalid local request JSON."));
            continue;
        };
        let Some(id) = request
            .get("id")
            .filter(|v| v.is_number() || v.as_str().is_some_and(|s| s.len() <= 128))
            .cloned()
        else {
            response(
                &output,
                Value::Null,
                Err("A numeric or short string request ID is required."),
            );
            continue;
        };
        let Some(method) = request.get("method").and_then(Value::as_str) else {
            response(&output, id, Err("Missing request method."));
            continue;
        };
        let params = request.get("params").unwrap_or(&Value::Null);
        let slot_pool = match method {
            "chat.send" => Some((&chat_count, CHAT_SLOTS)),
            "job.run" => Some((&job_count, JOB_SLOTS)),
            _ => None,
        };
        if let Some((counter, limit)) = slot_pool {
            let Some(slot) = Slot::acquire(counter, limit) else {
                response(
                    &output,
                    id,
                    Err("All slots for this request type are busy."),
                );
                continue;
            };
            let thread_slot = if method == "chat.send" {
                match ThreadSlot::acquire(&chat_threads, params) {
                    Ok(guard) => Some(guard),
                    Err(message) => {
                        response(&output, id, Err(message));
                        continue;
                    }
                }
            } else {
                None
            };
            let request_method = method.to_owned();
            let request_params = params.clone();
            let executable = binary.clone();
            let thread_output = output.clone();
            let thread_id = id.clone();
            match thread::Builder::new()
                .name(format!("vectra-{method}"))
                .spawn(move || {
                    let _slot = slot;
                    let _thread_slot = thread_slot;
                    let result = handle(&executable, &request_method, &request_params);
                    response(&thread_output, thread_id, result);
                }) {
                Ok(handle) => active.push(handle),
                Err(_) => response(&output, id, Err("Could not start a local request handler.")),
            }
        } else {
            response(&output, id, handle(&binary, method, params));
        }
    }
    // Allow work already accepted by the local process to finish after EOF.
    for handle in active {
        let _ = handle.join();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_chat_at_a_time_per_agent_and_thread() {
        let active = ChatThreads::default();
        let a = json!({"agent":"owner","thread":"main"});
        let b = json!({"agent":"owner","thread":"other"});
        let c = json!({"agent":"someone-else","thread":"main"});
        let first = ThreadSlot::acquire(&active, &a).unwrap();
        assert!(ThreadSlot::acquire(&active, &a).is_err());
        assert!(ThreadSlot::acquire(&active, &b).is_ok());
        assert!(ThreadSlot::acquire(&active, &c).is_ok());
        drop(first);
        assert!(ThreadSlot::acquire(&active, &a).is_ok());
    }

    #[test]
    fn chat_and_worker_slots_are_bounded_independently() {
        let chats = Arc::new(AtomicUsize::new(0));
        let jobs = Arc::new(AtomicUsize::new(0));
        let a = Slot::acquire(&jobs, JOB_SLOTS).unwrap();
        let _b = Slot::acquire(&jobs, JOB_SLOTS).unwrap();
        assert!(Slot::acquire(&jobs, JOB_SLOTS).is_none());
        assert!(Slot::acquire(&chats, CHAT_SLOTS).is_some());
        drop(a);
        assert!(Slot::acquire(&jobs, JOB_SLOTS).is_some());
    }
}

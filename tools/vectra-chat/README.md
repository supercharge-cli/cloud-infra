# Vectra chat prototype

The first local bootstrap for the Rust chat agent. It uses the installed
Supercharge executable as the authority for setup and model discovery, rather
than parsing or copying provider credentials.

From the Cloud Infra root:

```sh
cargo run --manifest-path tools/vectra-chat/Cargo.toml -- status
# If setup is needed, run interactively:
cargo run --manifest-path tools/vectra-chat/Cargo.toml -- setup
```

Set `VECTRA_SUPERCHARGE_BIN` only if the intended Supercharge build is not on
PATH. Both modes run under the current user's environment. `status` negotiates
local ACP and lists models without sending a prompt or creating an agent session.
A listed model is not proof of valid credentials. `setup` opens Supercharge's
own interactive login/setup; Vectra does not collect or persist credentials.

With both trusted binaries already built, install the separate local command:

```sh
tools/vectra-chat/scripts/install-local.sh /absolute/path/to/vectra-chat /absolute/path/to/dev-supercharge
vectra-chat status
vectra-chat repl
printf 'A private message\n' | vectra-chat chat -
```

The installer refuses to replace a different `~/.local/bin/vectra-chat`.
It does not replace Supercharge. `status` shows whether the model-only bridge
is available. The interactive prompt uses the default profile and thread unless
you supply IDs, and `/exit` ends the session.


## Model-only bridge contract

`vectra-chat chat "hello"` only works with a Supercharge build advertising
`initialize.result._meta.vectraChatModelOnlyVersion = 1`. The client sends
`_vectra/chat/complete` with `{"messages":[{"role":"user","content":"hello"}]}`
and expects `{"text":"..."}` as the JSON-RPC result. No model override, credential,
tool, workspace, or session ID is sent. Stock Supercharge builds fail closed
before receiving the chat message; there is no fallback to a coding session.

The companion Supercharge source change implements this opt-in extension. Build
that checkout and point the client at its binary; this does not replace your
installed Supercharge:

```sh
cargo build --manifest-path ../Cargo.toml --locked -p supercharge-pager-bin --bin supercharge-pager
VECTRA_SUPERCHARGE_BIN="$PWD/../target/debug/supercharge-pager" \
  cargo run --locked --manifest-path tools/vectra-chat/Cargo.toml -- chat "Reply with just: hello"
```

The chat client enables the endpoint only in its own child process. The
Supercharge handler uses the already selected provider, normal credential
selection, and backend-aware sampler with no coding tools. The first protocol version returns only the final text, not worker narration.
Use `chat --system-file ./prompt.txt "hello"` to pass an optional custom
system message from a trusted local settings file. The client tests cover both the negotiated method
and the unsupported-build path.


## Separate agents and quiet chats

The local prototype stores independent prompts and conversation histories by
agent and thread. SQLite must have FTS5 enabled. The DB defaults to
`$XDG_STATE_HOME/vectra-chat/state.sqlite3` (or the user's local state directory);
set `VECTRA_CHAT_DB` for a different local file. New files are private on Linux.

```sh
cargo run --manifest-path tools/vectra-chat/Cargo.toml -- profile reviewer ./reviewer-system.txt
cargo run --manifest-path tools/vectra-chat/Cargo.toml -- talk reviewer issue-17 "What should I check?"
cargo run --manifest-path tools/vectra-chat/Cargo.toml -- recall reviewer issue-17 "login flow"
```

`talk` prints only the final reply. It persists the complete successful turns,
sends a bounded recent window plus up to three matching older turns (2 KiB total),
and does not cross agent/thread boundaries. Automatic recall is keyword-based,
so it can miss paraphrases; `recall` lets you search older turns explicitly.
Agent profiles do not start a worker by themselves.

To dispatch explicitly from a terminal, use
`vectra-chat work <agent> <thread> <job-id> <workspace> "<brief>"`
and run `vectra-chat jobs <agent> <thread>` from another terminal for status.
The Rust client launches a separate Supercharge ACP session and verifies ask
mode before sending the brief. It does not answer approval requests on the
user's behalf. It reserves each workspace against overlapping runs and prints
only the terminal result. Multiple jobs can run in separate workspaces in
separate terminal processes. The prototype does not yet have a background
supervisor, interactive approval handoff, or model-driven worker routing. It does not automatically restart jobs left in running state
after a controller crash.

See [runtime and migration](RUNTIME.md) for worker routing, image budgeting, and E2B/B2 boundaries.


## Local adapter for app integration

`vectra-chat serve` is a stdio process, not an HTTP listener. Each line contains
`{"id":"1","method":"profile.list","params":{}}` or another typed request.
Results preserve the request ID; chat and coding jobs have independent
concurrency limits. Other methods: `profile.set`, `chat.send`, `chat.recall`,
`job.run`, `job.list`, `image.context`, and `workspace.info`. This is a
single-user local adapter, not a replacement for the authenticated Go
workspace host. The companion Vectrabot backend has an opt-in authenticated
`POST /v1/chat/experimental` route for `chat.send`; the current app UI and
production routes still use the existing backend flow.

## Chat browser steps

The workspace host can let chat drive the bot's own browser for small tasks
(see vectrabot docs/chat-browser.md). The model asks with
VECTRA_BROWSER_V1 plus one JSON action, and the host runs it and sends the page
back with "browserStep": true. This client only keeps history honest
(src/browser.rs): a step is saved as a short label such as
"[Browser step: open https://example.com]", never with typed field values;
an observation is saved as a bounded "[Browser result, untrusted page data]"
record instead of as the person's words; and a worker review that asks for a
browser step is rejected.

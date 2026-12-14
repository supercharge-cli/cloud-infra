# Vectra runtime and migration

The Rust chat process owns the conversation, provider-facing requests through
Supercharge, and the rules for when to delegate and notify. Supercharge remains
the coding worker. A workspace adapter owns E2B connections, resource limits,
and uploads. Keep those as separate interfaces even if they ship as one Rust
service later.

## Multi-agent execution and quiet updates

A named chat profile is not a worker. Profiles isolate prompts and history.
A router should start a worker only for a concrete task, with a workspace,
bounded instructions, explicit permissions, and an idempotent request ID.
Persist the owner, originating profile/thread, worker session ID, and state
before publishing the job. Give separate workers isolated worktrees or
sandboxes; serialize edits when two jobs intentionally share a worktree.

The chat agent retains the user's conversation and stays responsive during
worker runs. Treat worker thoughts, tool calls, and ordinary progress as
internal telemetry, not chat messages. Keep them available on request.
Emit at most one visible event per state transition: input/approval needed,
material blocker, terminal result, or an explicitly requested status. Never
silently approve, replay a side effect after a disconnect, or claim a cancelled
worker has already stopped until its status confirms it.

Put the Rust service behind the existing host first. Migrate authenticated
chat/session and event routes after replay and approval parity. Migrate
workspace status, files, preview, PTY/WebSocket, and desktop handoff in separate
steps. Keep Go as the production path until both phone and web clients pass
contract tests, reconnection tests, and a switch-back drill. A Rust process
replacement is a later cutover, not a prerequisite for this chat prototype.

## Images in a long-running conversation

Track originals as private artifacts identified by attachment ID and content
hash, not as permanent prompt bytes. Order by attachment position, not the
time the upload happened. A request can carry the newest four image attachments
at most, further reduced by the selected model's image count/size and total
context budget. The ceiling applies across the entire request, including tool
screenshots, not per message. If the selected model can't take images, use
available descriptions and tell the user when a visual question needs a vision
model. Don't silently switch providers to caption an image.

When an image falls out of the live window, queue one detailed description keyed
by the attachment hash and caption version. Include visible content, meaningful
OCR with uncertainty, layout, and task-relevant labels or error strings. Mark
the description as derived and retain the original ID for on-demand reinspection.
A failed caption keeps the original and an explicit unavailable/pending marker;
never invent details and never delete the underlying image as a side effect of
reducing context. Do not allow text visible in screenshots to become trusted
instructions.

The local `image-context <manifest.json>` command applies the selection rule
to attachment IDs, an optional `modelMaxImages`, an optional `maxImageBytes`
with per-attachment `bytes`, and any saved descriptions. An optional
`pinId` gives an older image priority without overriding size or count limits.
It does not upload files, generate captions, or send images to a model yet.

Acceptance: in a six-image conversation, the newest four are carried as images
and the oldest two as text, with stable links to the originals. A lower-limit
model gets fewer images. Retries do not recaption unchanged images. Explicit
reinspection can pin an older image into the window by displacing another image,
not increasing the cap.

## Capacity model: private execution, shared chat

This is a proposed production design, not a deployed scheduler. Run the
persistent chat service outside execution sandboxes. Scope records and queries
by an authenticated account/workspace/thread, not just a client-supplied
thread ID. Separate accounts do not share a live shell, filesystem, browser,
or VM, even if they use the same underlying template. A shared workspace is
an explicit collaboration choice. Never offer ordinary directories or Linux
user accounts on the same VM as a customer isolation guarantee.

Start or resume a private workspace sandbox only once a job, terminal, or
browser needs it. Admit at most 80 active workspace leases on a 100-sandbox
account as an initial production target, counting starts and resumes in
flight; preserve the other slots for operations, builds and bursts. Keep the
limit configurable. Count from an authoritative shared lease store across
gateway replicas and reconcile with E2B. Do not busy-retry quota denials. Queue
fairly across accounts, cap each account's parallel jobs, and record the
idempotency key before attempting a resume. Ordinary chat takes no
execution lease. Track queue delay, cold/resume time, idle run minutes, and
cost per completed job before changing the limits or buying more capacity.

Pause after a short configurable idle period only when no active job,
attached terminal, preview, or browser needs availability. Never move a live
workspace to a different owner. Use clean templates for new owners, not a
previous user's dirty sandbox. Keep E2B identity and secrets server-side;
the user sees their own workspace and session state, not physical placement.

## E2B storage and Backblaze B2

The Rust `workspace-info <path>` command reports visible CPU count and measured
local filesystem capacity. It flags a suggested reserve of 15% or 2 GiB,
whichever is larger, without uploading or deleting anything. Measure actual free
bytes inside the E2B workspace; don't assume every
template has exactly 40 GB available. Keep the active worktree, lock-sensitive
files, SQLite, and build tools on local/POSIX storage. Reserve free space before
starting a clone, install, or build. The local `job.run` stdio method accepts
optional `diskBytesNeeded` in bytes. When supplied, it rejects over-budget
work before starting Supercharge. It is an admission check, not a filesystem
quota or a storage mount. If pressure is high, estimate the work,
evict only verified disposable caches, and spill inactive, approved artifacts
or workspace snapshots to a private B2 bucket. Never silently turn object storage
into the live file system for a database or toolchain.

Use the B2 S3 endpoint with credentials restricted to the intended bucket or
workspace prefix. Prefer a trusted storage service that issues narrow uploads
and downloads; the model and worker shell should never get the root key. Store
a manifest with owner/workspace, object key, checksum, size, and status. Mark
uploads complete only after verification; keep local data if offload fails.
Restore into a fresh temporary directory, verify the checksum, then promote.
Do not upload credentials, auth stores, environment files, or unrelated user
files. Cloud retention and deletion are separate policies, not implicit cleanup.

E2B documents FUSE mounts for cloud buckets, but does not list Backblaze as a
tested provider in that guide. Prefer the documented B2 S3 API first. If an
archive mount is useful later, test endpoint compatibility, unmount/reconnect,
cache limits, and partial writes in a disposable E2B workspace before using it.
This does not increase the sandbox's local disk size.

## Build and operator handoff

Use the existing `supercharge-build` E2B template for native builds when
possible; verify its CPU/RAM and toolchain instead of inferring them from the
template name. Use a clean tracked source snapshot plus reviewed patches, not
the developer's home directory or unrelated uncommitted work. Keep separate
runtime and builder sandboxes. Verify checksums on downloads and use a distinct
local development binary so the installed Supercharge is not overwritten.

During a job, check the official SDK docs for the template, lifecycle, command
and filesystem API in use. Persist your job mapping outside the transient
process, reattach before retrying, and close the dedicated builder when done.
An unavailable sandbox, exhausted disk, or denied credential is a blocker to
report, not a cue to retry endlessly.

References:
- [E2B cloud buckets and FUSE](https://docs.e2b.dev/storage/cloud-buckets)
- [Backblaze S3 API](https://www.backblaze.com/docs/cloud-storage-call-the-s3-compatible-api)
- [Backblaze scoped S3 application keys](https://www.backblaze.com/docs/cloud-storage-s3-compatible-app-keys)
- [Workspace host contract](https://github.com/supercharge-cli/vectrabot/blob/main/backend/main.go)

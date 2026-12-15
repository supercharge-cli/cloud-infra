# Managed workspace runtime

The gateway installs signed user-space tools and backend services in running Supercharge workspaces. The gateway image also ships the compatible Go host. Attach the new host before enrolling a workspace. The runtime feed is disabled until configured.

## Release

Prepare a dedicated directory containing exactly the files to distribute. Include an executable health script and optional bin/ tools, preflight, and paired start and stop scripts. Use shebangs. Scripts run as the sandbox user in their release directory with a 15 second timeout each. Start must detach services and return. Stop and start must be idempotent, including after partial startup. Health must verify all managed services and integrations. Keep mutable data outside the release directory. Package dependencies ahead of time. Include tool registration in the integration's own lifecycle scripts. A release replaces the whole managed bundle. Do not include workspace data or credentials.

Use an Ed25519 private PEM file in the release runner only. Set VECTRA_RUNTIME_SIGNING_KEY_FILE to its path and VECTRA_RUNTIME_VERSION to an increasing positive integer. Run bash publish-runtime.sh /absolute/path/to/runtime > release.json for offline signing. With VECTRA_RUNTIME_UPLOAD_URL set, the publisher PUTs the signed JSON directly to the scoped HTTPS destination. Keep the upload URL in CI secrets. Limits are 64 MiB compressed and 256 MiB expanded.

On the designated template build only, set those three variables plus VECTRA_RUNTIME_RELEASE_DIR and VECTRA_RUNTIME_CANARY. The Supercharge build-vectra-daemon-template.sh script runs the canary executable with the built template alias then publishes on success. The canary must check the actual template and return nonzero on failure. Use one publisher across all hardware tiers.

## Rollout

Set VECTRA_RUNTIME_PUBLIC_KEY to the public PEM, VECTRA_RUNTIME_FEED to the direct HTTPS JSON URL and VECTRA_RUNTIME_TARGETS to one disposable sandbox ID. The gateway checks tracked running sessions during idle polling. Paused workspaces wait until running. Watch for [runtime] installed and confirm the tool and service work after reconnect. Expand to comma-separated sandbox IDs or * after verification. Two concurrent updates are allowed per gateway process. The managed bin directory is appended to PATH for newly launched host children. Existing binaries earlier on PATH take precedence.

## Recovery

Health or startup failure triggers a switch back to the previous directory and a restart of its services. A rejected release requires a higher version. For operator rollback, publish a known good bundle with a higher number. Remove target enrollment to stop future installs. Release directories are retained for inspection and require disk management. This mechanism cannot undo arbitrary external writes by hooks. It does not migrate operating systems, replace the gateway's own host updater, or restart services lost after a machine reboot. The native bot lock protects supervised jobs. Other activity is checked by polling and can race with installation.

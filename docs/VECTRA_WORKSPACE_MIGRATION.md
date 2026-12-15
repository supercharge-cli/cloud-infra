# Vectra workspace migration canary

Do not use Destroy to update an E2B image. The dashboard's **Move to new sandbox** copies workspace files and runtime configuration first.

For a one-workspace rollout, configure both server-only gateway variables:
- `VECTRA_MIGRATION_CANARY_SESSION_ID`: the exact gateway session ID for the authorized workspace.
- `VECTRA_MIGRATION_CANARY_TEMPLATE_ID`: the verified private E2B template ID (not an alias).

The gateway must require authentication. No HTTP client can submit a template override. The canary creates a new VM and checks that the Vectra CLI, Supercharge, workspace and daemon are ready before packing the old VM. Failed preflight or extraction does not change the session mapping. On success the old VM is paused rather than deleted; verify the new workspace before retiring the old VM. Do not set these variables for a different workspace without a fresh operator check. The setting is not a global default and does not change chat routing in the browser or Android clients.

The archive excludes rebuildable caches such as `node_modules`. Treat it as private: it also contains workspace configuration. The migration does not add a second billable workspace record.

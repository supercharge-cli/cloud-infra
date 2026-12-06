# Sandbox disk: how much, and how to get it

Measured 2026-12-06 on E2B Pro, project template `vectrabot-workspace`.

## Today

| Item | Value |
| --- | --- |
| Block device | 46.2 GiB, 44 GiB filesystem |
| Used on a fresh sandbox | 2.9 GiB (`/opt/ms-playwright` 0.9, `/usr` 1.6, `/opt/vectra` 0.2, `/home/user` 0.015) |
| Free for the user | about 41 GiB (the build targets 40960 MiB free) |
| Max the plan allows | 50 GiB free via `minFreeDiskMb` at template build (docs.e2b.dev/template/build) |
| Disk price | none; E2B bills only vCPU-seconds and GiB-seconds of RAM |

## Per-user estimate (free space needed)

| Profile | Contents | Free disk |
| --- | --- | --- |
| Low | one repo, `node_modules` 0.4-0.6 GiB, npm or bun cache under 1 GiB | 3-5 GiB |
| Typical | 3-5 repos, several `node_modules` (0.5 GiB each), npm + bun caches 1-2 GiB, Next build output, logs | 10-20 GiB |
| Heavy | monorepo checkout (next.js shallow clone is 0.4 GiB), Rust `target/` (a small Tauri app is 1.3 GiB, a large workspace 50+ GiB), Gradle and Android SDK (about 10 GiB), Docker images | 40-60 GiB |

## Recommendation

1. Rebuild the size templates with `VECTRABOT_TEMPLATE_MIN_FREE_DISK_MB=51200` (50 GiB free, the Pro maximum) and repoint when ready.
2. Keep pause/resume as the persistence layer. Pausing keeps the filesystem and memory, and paused sandboxes are kept until killed.
3. Add cleanup: prune package caches (`npm cache clean`, `bun pm cache rm`, `cargo clean` for stale targets), and have the gateway warn at 80% and block new work at 95% `df` use.
4. Ask E2B support for more than 50 GiB only if the heavy profile is a paid-plan promise.
5. Use object storage (R2/S3 via FUSE or rclone) for archives and artifacts only, not for working trees: FUSE mounts are slow for many small files.
6. Volumes are a private beta (no snapshots, slow metadata, no `flock`); do not depend on them yet.

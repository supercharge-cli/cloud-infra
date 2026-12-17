# vectrabot-workspace

E2B template for vectrabot workspaces. It starts from the Supercharge desktop
image (`supercharge-full-sandbox`: Supercharge CLI, Xvfb desktop, Chrome, VNC,
desktop runtime, wake doorbell) and adds:

- the vectrabot workspace host at `/opt/vectrabot/sandbox-host`, run as the app
  daemon on **:8790**. It boots with no sessions and accepts the first one the
  gateway writes on attach (`/home/user/.vectrabot/sessions`). The gateway
  still installs its own host build when its digest differs.
- `lockdown.sh`, which rejects public traffic to the internal desktop ports
  **5900, 6080, 9222, 9223**. E2B forwards loopback listeners to the sandbox's
  public address; without the rule Chrome's debugging port and raw VNC would be
  reachable from `<port>-<sandbox>.e2b.app`. 8790 (session auth), 8788 (wake)
  and app preview ports stay reachable.

Build (E2B Pro, `E2B_API_KEY` set):

```bash
(cd ../../../vectrabot/backend && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o "$OLDPWD/sandbox-host" .)
node build.mjs vectrabot-workspace
```

The gateway's default Supercharge template is `vectrabot-workspace`;
`SUPERCHARGE_E2B_TEMPLATE` still overrides it.

## Sizes

vCPU and RAM are set when the template is built; `Sandbox.create` cannot change
them. The gateway therefore picks a template per plan size
(`SANDBOX_TEMPLATES` in `apps/gateway/src/index.ts`). `Sandbox.create` returns
404 for the short aliases, so the gateway uses the template IDs and maps the
aliases to those IDs:

| Size | Template | Template ID | Override env |
| --- | --- | --- | --- |
| 2 vCPU / 4 GiB | `vectrabot-v2-2c4g` | `a6xnkqf2i33azou2zsr2` | `SUPERCHARGE_E2B_TEMPLATE_2C4G` |
| 4 vCPU / 8 GiB | `vectrabot-v2-4c8g` | `6tsnjqaz6a1o7bi8wrip` | `SUPERCHARGE_E2B_TEMPLATE` |
| 8 vCPU / 8 GiB | `vectrabot-v2-8c8g` | `pj5lz1c79loflttws63g` | `SUPERCHARGE_E2B_TEMPLATE_8C8G` |
| 16 vCPU / 16 GiB | `vectrabot-v2-16c16g` | `wjq7uzmygecwhgw94ctw` | `SUPERCHARGE_E2B_TEMPLATE_16C16G` |

The previous defaults were the vectra-supervised-v1481-* templates (2c4g mctmof6o9o7d08or2jjp, 4c8g qdvt8ld3bmvfmoh88c26, 8c8g xidd9suu9tqeffhf9swz, 16c16g 0jtpdtzvh9dv15kxeh9f), and an env override set in Coolify takes precedence over these defaults.

When no size is requested, the gateway uses the 4 vCPU / 8 GiB template.
16 vCPU / 16 GiB is the E2B Pro cap; `build.mjs` refuses anything larger. Build a
size with:

```bash
VECTRABOT_TEMPLATE_CPU=16 VECTRABOT_TEMPLATE_MEMORY_MB=16384 node build.mjs vectrabot-16c16g
```

Disk is set at build time too, never by `Sandbox.create`. The vectrabot-v2-* size templates were built with `VECTRABOT_TEMPLATE_MIN_FREE_DISK_MB=51200` and have a 54 GiB device with about 51 GiB free. That setting asks
for the Pro maximum of 50 GiB free; it needs `e2b` >= 2.49 (the gateway lockfile
pins 2.46, so build from a scratch install of a newer `e2b`).

## Browser

The base image runs Chromium on each bot desktop with DevTools on loopback
(main 9222, bot slot N 12000+N). Supercharge's desktop tools and Vectra chat's
small browser tasks both use it. BrowserOS neo is not installed: see
docs/browseros-neo.md for why and the options. To test a host build without
touching production, build under a separate alias, for example
node build.mjs vectrabot-workspace-browser-test.

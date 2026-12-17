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

| Size | Alias | Template ID | Override env |
| --- | --- | --- | --- |
| 2 vCPU / 4 GiB | `vectrabot-2c4g` | `diljnuuwzgantt0rcxnn` | `SUPERCHARGE_E2B_TEMPLATE_2C4G` |
| 4 vCPU / 8 GiB | `vectrabot-workspace` | `40fipp0lkda0llck7a8l` | `SUPERCHARGE_E2B_TEMPLATE` |
| 8 vCPU / 8 GiB | `vectrabot-8c8g` | `e9audeqyndp3nl2pq72z` | `SUPERCHARGE_E2B_TEMPLATE_8C8G` |
| 16 vCPU / 16 GiB | `vectrabot-16c16g` | `zaz2e9qaa8inkpoa6rf3` | `SUPERCHARGE_E2B_TEMPLATE_16C16G` |

When no size is requested, the gateway uses the 4 vCPU / 8 GiB template.
16 vCPU / 16 GiB is the E2B Pro cap; `build.mjs` refuses anything larger. Build a
size with:

```bash
VECTRABOT_TEMPLATE_CPU=16 VECTRABOT_TEMPLATE_MEMORY_MB=16384 node build.mjs vectrabot-16c16g
```

Disk is set at build time too, never by `Sandbox.create`. The current templates
get a 46.2 GiB block device with about 41 GiB free (the build log reports a
40960 MiB free-space target). `VECTRABOT_TEMPLATE_MIN_FREE_DISK_MB=51200` asks
for the Pro maximum of 50 GiB free; it needs `e2b` >= 2.49 (the gateway lockfile
pins 2.46, so build from a scratch install of a newer `e2b`). Built that way,
`vectrabot-workspace-16g` (16 vCPU / 16 GiB) has a 54 GiB device with 51 GiB free.

## Browser

The base image runs Chromium on each bot desktop with DevTools on loopback
(main 9222, bot slot N 12000+N). Supercharge's desktop tools and Vectra chat's
small browser tasks both use it. BrowserOS neo is not installed: see
docs/browseros-neo.md for why and the options. To test a host build without
touching production, build under a separate alias, for example
node build.mjs vectrabot-workspace-browser-test.

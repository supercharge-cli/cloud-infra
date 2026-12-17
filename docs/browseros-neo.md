# BrowserOS neo: research and decision

## What it is

BrowserOS neo (formerly BrowserClaw) is BrowserOS's Chromium-based browser built for AI agents. It runs on the user's machine with their real profile and logins. It exposes one streamable-HTTP MCP server on loopback, by default `http://127.0.0.1:9200/mcp`, though the port can change. The main tool is `run`, which executes Playwright-style scripts plus `neo.*` helpers. It also has `snapshot`, `act`, `navigate`, `tabs`, `request_human_help`, and, with ultrafast, `pursue`. Its own agent skill is recorded at `.agents/skills/browseros-neo/SKILL.md`.

- **Linux install:** an AppImage or a DEB for x64 and arm64 from `https://cdn.browseros.com/download/BrowserOS_neo.{AppImage,deb}`. It does not update itself on Linux. Version 0.52.1.1 was current on 2026-11-01; the AppImage is about 224 MB.
- **Agent setup:** in the app, open the sidebar, choose **Connected agents**, and copy the MCP URL, or add it by hand as a server named `browseros-neo`. The installed Supercharge (1.4.44) supports this with `supercharge mcp add browseros-neo http://127.0.0.1:<port>/mcp --transport http --scope user`.

## Licence and terms: not bundled

- **Source code:** AGPL-3.0, at github.com/browseros-ai/BrowserOS.
- **Terms & Conditions** (browseros.com/terms, updated 13 March 2026), which cover the software and the downloads:
  - They grant a licence that is personal and non-transferable.
  - Users agree not to "commercially exploit our Services without our written permission, including licensing, selling, renting, or leasing parts of our Software".
  - Users agree not to "build a product or service that competes with BrowserOS".

Vectra Cloud sells hosted workspaces. Pre-installing the official BrowserOS neo build in every paid sandbox would hand their software to paying users under our product, which conflicts with those terms. So the workspace template does **not** install BrowserOS neo, and no build flag does so.

## What ships instead

Chat browser control uses the Chromium the base image already runs on every bot desktop, which Supercharge's own desktop and browser tools also use. It drives that browser over the Chrome DevTools Protocol from the workspace host. See `docs/chat-browser.md` in the vectrabot repo and `tools/vectra-chat/src/browser.rs` here.

## Ways to add BrowserOS neo later (owner's decision)

1. **Ask for permission.** Email founders@felafax.ai for written permission to pre-install neo in hosted workspaces. With a yes, `build.mjs` can add the DEB, autostart neo on the bot desktop, and register its MCP with Supercharge.
2. **Let users bring their own.** A user installs neo in their own workspace themselves, accepting the terms personally, and runs the `supercharge mcp add` command above. The worker then sees neo's tools.
3. **Build from AGPL source.** Our own rebranded build would carry AGPL duties: source offer, network-use clause and notices. It is also a Chromium-sized build. Not recommended.

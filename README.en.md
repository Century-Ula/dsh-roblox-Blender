# Roblox & Blender for DeepSeek Harness (2.x)

> Drive **Roblox Studio** from the DSH agent, with optional headless **Blender / 3ds Max** for
> DCC work. Version 2.x runs on **StudioCore**, an original engine: no ZeroScript-Free, no
> Python, no browser extension. It speaks MCP stdio to the `StudioMCP.exe` that ships with
> Roblox Studio.

[Architecture](docs/ARCHITECTURE.md) · [Licensing](docs/LICENSING.md) · [Changelog](CHANGELOG.md)

![Console](https://github.com/Century-Ula/dsh-roblox-Blender/releases/download/v1.3.0/console-live.png)

## What it is

A DSH plugin that adds `roblox_*` tools to the agent: read/write scripts, walk the game tree,
execute Luau, capture screenshots, run Play tests, upload assets, plus optional headless
Blender / 3ds Max. It also ships:

- a **sidebar panel** (dsh-Roblox-dev) with engine/Studio status and one-click start;
- a **web console** at `/roblox-blender` on the DSH web server;
- **windowless auto-start**: the engine is spawned hidden with DSH, no terminal window.

## Architecture

```
DSH agent → lib/ (RobloxBridge facade) → core/ StudioCore → MCP stdio → StudioMCP.exe → Studio
```

- Engine owns discovery, handshake, `tools/list`, `tools/call`, restart/backoff (kill the MCP
  child and it is back in about a second; measured 550 ms).
- Multi-Studio is supported through `studio_id`; detection verifies a real read, not just a
  live process.
- No Python, no browser extension, no port exposure.

## Requirements

- Windows 10/11 (windowless launch via `wscript`)
- DeepSeek Harness 0.2.x desktop
- Node.js ≥ 20
- Roblox Studio (its bundled `StudioMCP.exe` is used; **not** redistributed)
- Optional: Blender / 3ds Max for the `dcc_*` tools

In Studio enable **Assistant AI → … → Manage MCP Servers → Enable Studio as MCP Server**.

## Install

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

The installer detects whether the profile uses `dsh.profile.bundles` (bundle mode, default on
0.2.x) or only `cordis.patch.yml` (patch mode) and does the right thing. It is idempotent and
preserves existing `config` values. Options: `-DryRun`, `-Profile <name>`, `-Mode bundle|patch`,
`-SkipLink`.

Upgrading from 1.x (`dsh-zeroscript`) is the same command: old dependency, bundles entry and
patch entry are migrated, `config` (including `openCloudKey`) is kept, the old junction removed.

Uninstall: `powershell -ExecutionPolicy Bypass -File .\uninstall.ps1`
(`-KeepLegacy`, `-KeepLink`, `-DryRun` supported).

## Verify

```powershell
curl http://127.0.0.1:<dsh-port>/roblox-blender-version
curl http://127.0.0.1:<dsh-port>/roblox-blender/api/status
node .\core\cli.mjs status
node .\tools\check-engine.mjs
```

### In the plugin manager

The plugin manager reads the bundle's `locale/*.json` (title, description, detail) and
`icon.svg`, so **Settings → Plugins** lists it as “Roblox & Blender” and the detail page
shows `docs/preview.svg`. This is display metadata only; if the row still looks stale,
reopen the plugin manager page or restart DSH.

## Configuration

Set overrides in the profile's patch entry (see `cordis.patch.example.yml`): `autoLaunch`,
`exposeTools` (`all`/`generic`), `toolPrefix`, `toolCallTimeoutMs`, `statusPollMs`,
`studioMcpPath`, `logLevel`, `blender`/`max`/`zbrush`, `openCloudKey`, `creatorUserId`/
`creatorGroupId`, and `licenseKey` for commercial builds.

## Tools

Always-on: `roblox_status`, `roblox_list_tools`, `roblox_call`. With `exposeTools: all` every
Studio tool gets its own DSH tool (30+: `execute_luau`, `script_read`, `multi_edit`,
`search_game_tree`, `get_studio_state`, `screen_capture`, `start_stop_play`, asset tools,
generation tools, …). Check `roblox_list_tools` for the current set, it follows the Studio
version. Optional DCC: `dcc_status`, `dcc_blender`, `dcc_max`, `dcc_upload_to_roblox`.

## Troubleshooting

- Engine not starting: `node tools/check-engine.mjs`, `node core/cli.mjs status --json`, then
  `logs/startup.log` and `logs/studio-core.log`.
- Studio not listed: enable the Studio MCP server in Studio.
- Console 404: plugin not loaded - restart DSH, check `dsh.profile.bundles` or the `?m=N`
  patch entry; `/roblox-blender-version` tells you whether the plugin is live.
- Code changes not applied: bump `?m=N` or restart DSH (HMR can stall on old instances).

## Development

```bash
npm test            # offline: detect/client/multiserver/robloxUpload/profile-config/licensing/core
npm run test:live   # needs a real DSH/Studio: bridge/routes
npm run core -- status
node tools/build-dist.mjs   # closed-source distribution drop
```

`core/` must not import DSH internals; `lib/` is the DSH-facing facade, routes and UI.

## License

The 2.x runtime (`core/` + `lib/`) is distributed as closed source; the MIT license in this
repository covers the published 1.x history. See [docs/LICENSING.md](docs/LICENSING.md).
Roblox's `StudioMCP.exe` is not included or redistributed; ZeroScript-Free code is not reused
(upstream credit only). "Roblox" is a trademark of Roblox Corporation; no affiliation implied.

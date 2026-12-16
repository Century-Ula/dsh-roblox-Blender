# Changelog

All notable changes to **dsh-roblox-Blender** are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/).

- 发布维护：更新版本号、重建包含运行时、工具与文档的发布包并补齐校验；Roblox Studio 与 DCC 控制功能不变。
## [2.0.2] — 2026-12-16

- Release maintenance: version bump, reproducible package with runtime/tools/docs and checksums; no functional changes.

## [2.0.1] — 2026-11-24

### Added

- DSH plugin-manager metadata, now published to the private repository:
  `locale/{en,zh,zh-CN}.json` (title, description, detail document), `icon.svg`,
  `docs/DETAIL*.md` and `docs/preview.svg`. An installed plug-in shows a proper
  title, description, icon and detail preview under Settings → Plugins instead
  of a bare `link:` row.

## [2.0.0] — 2026-11-22

The ZeroScript-Free runtime is gone. 2.x speaks MCP directly to Roblox's own
`StudioMCP.exe` through **StudioCore**, an original engine.

### Added

- `core/` StudioCore engine: `discovery.js` (finds the `StudioMCP.exe` bundled with
  Roblox Studio), `mcp/stdio.js` (line-delimited JSON-RPC transport with timeouts,
  out-of-order matching and tree-kill), `mcp/session.js` (protocol negotiation,
  `tools/list` retry until Studio advertises tools, transient-error retry, restart
  with exponential backoff), `mcp/catalog.js`, `studio.js` (multi-Studio resolution
  and real-read verification), `core.js` facade, `cli.mjs` (`node core/cli.mjs status`).
- `core/licensing.js` + `tools/license-gen.mjs`: offline Ed25519 license tokens with
  optional machine binding (no license server). `docs/LICENSING.md` documents the
  closed-source strategy, key handling and what is intentionally not redistributed.
- `tools/build-dist.mjs`: builds the distributable drop (`dist/`, BUILD_INFO.json,
  optional zip) and can embed the vendor license public key.
- `tools/check-engine.mjs`: "is StudioMCP there?" preflight, also used by `install.ps1`.
- Tests: `tests/core.test.mjs` (15 cases) and `tests/licensing.test.mjs` (13 cases),
  both fully offline; fake MCP server in `tests/fixture/fake-mcp.mjs`.

### Changed

- `lib/` is now a facade over StudioCore instead of a WebSocket client of the Python
  bridge: `bridge.js` keeps the old `RobloxBridge` API (`status`/`tools`/`callTool`/
  `subscribe`), with `engine` exposing the full StudioCore status.
- `lib/detect.js` rewritten for the new verdicts (`engine-offline`, `engine-starting`,
  `mcp-down`, `studio-closed`, `probe-unknown`, `connected`) and engine-based proof.
- No Python requirement, no browser extension, no 17613 port. The Studio MCP server is
  launched as a hidden child process and dies with DSH.
- `install.ps1` / `uninstall.ps1`: the "find `bridge.py`" step became a StudioMCP
  preflight; wording now talks about the engine, not Bridge/Python.
- `cordis.patch.example.yml` config keys cleaned up (`port`/`bridgeDir` removed;
  `studioMcpPath`/`logLevel` documented).

### Removed

- `lib/launcher.js`, `tests/launcher.test.mjs`, `tests/fixture/bridge.py`, the
  self-healing bridge starter in `lib/index.js` and every Python-related config key.

## [1.3.0] — 2026-11-16

### Changed

- **Renamed to `dsh-roblox-Blender`.** Repository, package name, plugin id, HTTP routes,
  sidebar panel and web console all follow the new name; the old `dsh-zeroscript` /
  `/zeroscript` paths are gone. `install.ps1` migrates existing installs automatically
  (dependency, `dsh.profile.bundles`, patch entries, junction) and keeps `config` untouched.
- **Installer now defaults to bundle mode** when the profile supports it
  (`dsh.profile.bundles`), so the plugin shows up in the DSH plugin manager; patch mode remains
  as a fallback (`-Mode patch`). `uninstall.ps1` cleans both old and new ids.
- The sidebar panel and console are branded **Roblox & Blender**; the console lost a hard-coded
  `127.0.0.1:19387` link that broke whenever DSH picked another port.
- Version bumped to `1.3.0`.

### Added

- `tools/profile-config.mjs`: dependency-free helper that edits a profile's
  `package.json` / `dsh.profile.bundles`, used by both installers; covered by
  `tests/profile-config.test.mjs`.

## [1.2.1] — 2026-11-13

### Fixed

- **Auto-launch failed when a newer Python landed on PATH without `websockets`.**
  `findPython()` only checked `python --version`, so a freshly installed Python
  3.13 was chosen even though bridge.py dies on `import websockets` — invisibly,
  because the spawn is hidden. The panel then stayed on "Bridge offline" with no
  explanation. Interpreter selection now probes the real requirement
  (`Python >= 3.9` **and** an importable `websockets`), skips candidates that
  fail, and logs each rejection.
- **`py` was selected but cannot be used for the hidden launch.** `py -3.11` and
  even a full path to `py.exe` pass the probe yet do not start the script through
  `WScript.Shell.Run` (verified). Candidates are now resolved to the concrete
  `python.exe` reported by `sys.executable`, and explicit install paths are
  tried before launcher shims.
- Launch failures are now written to `logs/startup.log`
  (`launch (auto-heal): started ... (python: ...)` / `launch (...): FAILED - ...`)
  and exposed as `launch` in `/zeroscript-version`, so "bridge offline" always has
  a readable cause.

## [1.2.0] — 2026-10-23

### Added

- **DSH bundle packaging.** `package.json` now declares
  `dsh.bundle.patch: ./cordis.patch.yml` and the repo ships that patch layer, so
  the plugin can be installed as a normal DSH profile bundle (plugin manager)
  in addition to the `install.ps1` profile-patch route. Use one of the two
  routes at a time — both at once would register the plugin twice.
- `cordis.patch.yml` (bundle layer) added to `files`.

### Changed

- Repository renamed from `mspd-ms` to **`dsh-zeroscript`**; all links in
  README / package.json / docs updated.
- Version bumped to `1.2.0`; release asset `dsh-zeroscript-1.2.0.zip`.

## [1.1.0] — 2026-10-23

First public release, verified against **DSH 0.2.0-rc.2** on Windows 11.

### Fixed

- **The plugin could silently fail to load on DSH 0.2.** `lib/index.js` had a
  static `import '@deepseek-ai/schemastery'`. That package is a DSH internal, and
  when the profile's link to it went stale the import failed *before* any plugin
  code ran — no tools, no routes, no `logs/startup.log` entry, while the loader
  entry still read `active`. The dependency is gone; config defaults are applied
  inside `start()` instead, so the plugin now imports nothing but Node built-ins.
- **`roblox_status` reported a false "verified" state when several Studios were
  open.** With more than one Studio attached, MCP requires an explicit
  `studio_id`; the rejection arrives as ordinary text with `ok: true`, so the old
  verification call treated an error message as proof. Detection now lists the
  attached Studios (`list_roblox_studios`, no `studio_id` needed), reads one
  Studio's state with its id, and requires the real state text back.

### Added

- `install.ps1` / `uninstall.ps1`: one-command install and removal for a DSH
  profile (idempotent, backs up `cordis.patch.yml`, never touches your config
  block).
- `tools/verify-detect.mjs`: runs the detection ladder against a live bridge,
  outside DSH, for troubleshooting.
- `README.en.md`, `docs/DEVELOPMENT.md`, and this changelog.
- `.gitignore` that keeps generated models, logs and secrets out of git.

### Changed

- Reworked the README into a public introduction + installation tutorial.
- Version bumped to `1.1.0`; tests updated to resolve a `studio_id` so they pass
  with multiple Studio windows open.

## [1.0.0] — 2026-10-15

Initial internal version.

- Host half: 28–30 Studio tools registered as first-class DSH tools, plus
  `roblox_status`, `roblox_list_tools` and `roblox_call`.
- Standalone console page at `/zeroscript` and a DSH sidebar panel.
- WebSocket client for `bridge.py` with reconnect, status polling and request
  correlation.
- Hidden (`wscript`) auto-start of `bridge.py`, crash healing, and a four-layer
  Studio detection ladder.
- Optional DCC tools that drive Blender and 3ds Max headlessly, and upload the
  resulting models to Roblox through Open Cloud.

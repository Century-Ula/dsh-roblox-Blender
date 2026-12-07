# StudioCore 架构说明（v2 规划与实现记录）

> 本文是 **StudioCore** —— dsh-roblox-Blender v2 的自研底层引擎 —— 的设计与合规说明。
> 面向维护者与法律审阅；用户安装请看 [README](../README.md)，插件契约见 [DEVELOPMENT.md](DEVELOPMENT.md)。

## 0. 一句话

StudioCore 是一个 **零依赖、无 Python、无浏览器扩展** 的 Node 引擎：它直接启动 Roblox 官方随 Studio 安装的 `StudioMCP.exe`，用 stdio JSON-RPC 驱动 Roblox Studio，并把它包装成 DSH 插件、控制台与工具目录。

```
DSH Agent / 控制台 / 侧栏面板
        │  进程内调用（无 WebSocket、无被包装的解释器）
        ▼
lib/*（DSH 适配层：工具注册、HTTP 路由、控制台、client 模块）
        ▼
core/*（StudioCore 引擎；本仓库私有部分）
  discovery → lifecycle → mcp/stdio → mcp/session → catalog / studio
        ▼
Roblox 官方 StudioMCP.exe ──(本机 Studio MCP)── Roblox Studio
```

## 1. Clean-room 与许可边界

**结论：StudioCore 不包含、不重用、不再分发 ZeroScript-Free 的任何代码。**

| 组件 | 归属 | 许可 | StudioCore 如何处理 |
|---|---|---|---|
| `bridge.py`（WebSocket ↔ stdio 桥） | ZeroScript-Free 作者 | GPL-3.0-or-later | **不使用**，由 `core/mcp/*` 自研替代 |
| `launch_studio_mcp.py`（StudioMCP 启动器） | ZeroScript-Free 作者 | GPL-3.0-or-later | **不使用**，由 `core/discovery.js` + `lifecycle` 自研替代 |
| `start.bat` / `MacOS_Start.command` | ZeroScript-Free | GPL-3.0 | **不使用**，不再需要终端启动 |
| `zeroscript-extension/`（浏览器扩展） | ZeroScript-Free | GPL-3.0 | **不使用**，DSH 插件不需要浏览器扩展 |
| `StudioMCP.exe` | Roblox Corporation | 随 Roblox Studio 分发的官方组件 | **只在本机定位并启动**，不随本插件分发、不修改 |
| MCP（Model Context Protocol）规范 | Anthropic / 社区 | 公开规范 | 依据公开规范实现（`initialize` / `tools/list` / `tools/call` 等） |

实现原则：

1. **只依据公开规范与本机黑盒观察**（stdio 帧格式、握手顺序、错误文本形态），不复制上游实现代码；
2. 上游目录（如 `D:\下载\文件\ZeroScript-Free-1.5.5`）仅作为**行为参照**，运行时不读取、不依赖；
3. 我们的代码以 MIT/商业许可自行选择；v1.3.0 及以前公开的 MIT 代码保持原许可，不受本文件影响；
4. 不内嵌、不打包、不再分发 Roblox 的任何二进制或资源；用户机器上必须已有合法安装的 Roblox Studio。

## 2. 模块表（`core/`）

| 文件 | 职责 |
|---|---|
| `core/discovery.js` | 定位 Studio 与官方 `StudioMCP.exe`：扫 `%LOCALAPPDATA%\Roblox\Versions`、`%ProgramFiles%\Roblox\Versions` 等；只选同时存在 `RobloxStudioBeta.exe`/`RobloxStudio.exe` 与 `StudioMCP.exe` 的目录（防僵尸目录）；支持 `STUDIO_MCP_PATH` 覆盖；带 TTL 缓存 |
| `core/mcp/stdio.js` | stdio JSON-RPC 传输：`spawn`（无窗口）、逐行分帧、id→pending、超时/取消、stderr 环形缓冲、进程退出事件、`killTree()` |
| `core/mcp/session.js` | MCP 会话状态机：`initialize`（协议版本协商）→ `notifications/initialized` → `tools/list`（等 Studio 绑定，分级重试）→ `tools/call`（瞬断重试、崩溃重建） |
| `core/mcp/catalog.js` | 工具目录：名字/描述/schema 归一化、能力探测、按前缀暴露给 DSH |
| `core/studio.js` | Studio 注册表：`list_roblox_studios`、`studio_id` 解析（0 报错 / 1 自动 / N 强制显式）、“已连接”判定（真实读调用成功） |
| `core/lifecycle.js` | 子进程生命周期：启动、优雅停止、崩溃重启（指数退避）、僵尸端口清理（只清自家进程树） |
| `core/health.js` | 健康检查与状态：心跳、计数、`lastError`/`stderrTail`、事件广播 |
| `core/license.js` | 闭源许可校验（Ed25519，离线）、feature gates、试用期；**默认零联网** |
| `core/log.js` | 日志：追加写 `logs/`、轮转、密钥脱敏 |
| `core/cli.mjs` | 脱离 DSH 的调试 CLI：`status` / `tools` / `call` |

## 3. MCP 协议事实（实现依据）

以下是从本机 StudioMCP 观测到的行为，作为自研实现的兼容基线：

- 传输：**每行一个 JSON 对象**（`JSON.stringify(payload) + "\n"`），不是 `Content-Length` 分帧；
- 握手：`initialize` 参数 `{protocolVersion, capabilities:{}, clientInfo:{name, version}}`；
  成功后发 `notifications/initialized`；
- 工具列表：`tools/list` 返回 `{tools: [...]}`；StudioMCP 刚启动时可能返回空数组，
  需等它绑定 Studio（通常数次重试内出现，最多约 10–20 秒）；
- 调用：`tools/call` 参数 `{name, arguments}`；结果 `{content:[{type:'text'|'image', ...}]}`，
  image 项为 `{data: base64, mimeType}`；错误可能放在 `isError:true` 或 JSON-RPC `error`；
- 多开：工具参数接受 `studio_id`；`list_roblox_studios` 返回 `{"studios":[{id, name, ...}]}`；
- Studio 内置 MCP 使用本机回环端口 **13469**；若该端口被遗留的 `StudioMCP.exe` 占用，
  新实例可能无法绑定（v1.3.0 上游会周期性重启的已知问题，StudioCore 目标是不出现）。

协议版本候选：`2024-11-05`（本机实测）、`2025-03-26`、`2025-06-18`。`initialize` 失败时
从服务端错误里解析支持的版本并重试。

## 4. 状态机

```
idle → launching → handshaking → waiting-for-studio → ready
                     ↘ degraded（无 Studio/未启用 MCP） ↗
ready → (进程退出/连续心跳失败) → restarting → handshaking → …
```

- `ready` 的判定不是“进程活着”，而是 `tools/list` 非空 **且** 一次真实读调用成功；
- 心跳默认 20 秒一次（廉价 `get_studio_state`，3 秒超时）；连续 2 次失败先尝试重握手，
  仍失败才重启，避免上游“每 90 秒无故重启”；
- 重启退避：0.4s → 1s → 2s → 4s → 最高 15s；连续 5 次失败进入 60s 冷却并暴露错误。

## 5. 数据流与对外接口

- DSH 工具名保持 `roblox_*`（`roblox_status` / `roblox_list_tools` / `roblox_call` + 动态工具）；
- HTTP 路由保持 `/roblox-blender*`：`/api/status`、`/api/tools`、`/api/call`、
  `/api/launch`、`/api/reconnect`、`/api/detect`、`/api/netcheck`、`/api/host`、`/api/events`；
- `/api/status` 新增 `core:{state,pid,tools,restarts,lastError}`，保留 `connected/studio/servers` 兼容键；
- 配置删除 `port` / `bridgeDir`（读到仅告警），新增 `studioMcpPath`（可选显式路径）；
- 环境变量：`STUDIO_MCP_PATH` 可强制指定官方 `StudioMCP.exe`。

## 6. 失败模式与对策

| 情况 | 行为 |
|---|---|
| 未安装 Studio / 版本目录不配对 | 明确报错 + 安装/修复指引，不进入重启循环 |
| Studio 开着但未启用 MCP | `tools/list` 空 → `waiting-for-studio`，提示在 Studio 中启用 |
| Studio 中途关闭 | 状态 `degraded`，Studio 重开后自动恢复 |
| 遗留 StudioMCP 占 13469 | 只清理自家进程树或路径位于 Roblox 目录且非 Studio 本体的僵尸；绝不杀 Studio |
| 瞬时断连 | 一次重试 + 重握手，仍失败才重启进程 |
| 多开 Studio | 1 个自动选中；N 个要求 `studio_id`，错误信息列出 id/name |
| 热重载/DSH 退出 | dispose 杀进程树 + `process.on('exit')` 兜底，防孤儿 |
| 许可失效 | 不崩溃：核心只读能力可用，高级 gates 关闭并提示 |

## 7. 闭源分发

- 源码驻私有仓库；发布物为压缩后的 `dist/`（无 sourcemap），含安装脚本与 EULA；
- 许可 token 通过 profile patch 的 `config.licenseKey`（或环境变量 `STUDIO_CORE_LICENSE`）提供：
  `${payload}.${sig}`，Ed25519 离线校验，公钥随构建内嵌（`core/licensing.js`），私钥只留在
  你机器上（`tools/license-gen.mjs keygen/issue/verify`）；
- 诚实声明：JS 分发可被阅读，许可机制用于契约约束而非不可破解的 DRM；
- 不内嵌任何 API key；日志脱敏；默认不上报任何使用数据。

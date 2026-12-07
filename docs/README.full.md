# Roblox & Blender for DeepSeek Harness（2.x）

> 用 DSH Agent 直接驱动 **Roblox Studio**，可选联动 **Blender / 3ds Max** 做无头建模。
> 2.x 起底层换成自研的 **StudioCore 引擎**：不依赖 ZeroScript-Free、不需要 Python、
> 不需要浏览器扩展，只通过 MCP stdio 与 Roblox Studio 自带的 `StudioMCP.exe` 通信。

[上游致谢](#致谢) · [架构](docs/ARCHITECTURE.md) · [许可策略](docs/LICENSING.md) · [更新日志](CHANGELOG.md)

![控制台](https://github.com/Century-Ula/dsh-roblox-Blender/releases/download/v1.3.0/console-live.png)

---

## 目录

- [它是什么](#它是什么)
- [架构](#架构)
- [前置要求](#前置要求)
- [安装](#安装)
- [验证](#验证)
- [使用](#使用)
- [配置](#配置)
- [工具](#工具)
- [从 1.x 升级](#从-1x-升级)
- [排错](#排错)
- [开发与测试](#开发与测试)
- [闭源与许可](#闭源与许可)
- [致谢](#致谢)

## 它是什么

DSH（DeepSeek Harness）插件。装上之后，Agent 里会多出一组 `roblox_*` 工具：读写脚本、
遍历场景树、执行 Luau、截图、Play 测试、资产上传、角色导航……以及可选的 Blender /
3ds Max 无头建模。同时提供：

- **侧栏面板**（DSH 左侧栏「dsh-Roblox-dev」）：一眼看到引擎/Studio 状态，点一下就能启动引擎；
- **独立控制台网页** `/<DSH Web 地址>/roblox-blender`：浏览器里直接调任意 Studio 工具；
- **无窗口自动启动**：打开 DSH 就在后台静默拉起 StudioMCP 引擎，不需要终端窗口、不需要手点。

## 架构

```
DSH Agent
   │  tools / console / sidebar panel
   ▼
dsh-roblox-blender (lib/)
   │  RobloxBridge 门面
   ▼
StudioCore (core/)             ← 原创实现，无 GPL 代码
   ├─ discovery.js   找到 Roblox Studio 自带的 StudioMCP.exe
   └─ mcp/           自研 MCP stdio 客户端（逐行 JSON-RPC）
        │  initialize / tools/list / tools/call
        ▼
Roblox StudioMCP.exe（Roblox 官方，随 Studio 安装，不分发）
        │
        ▼
Roblox Studio（在 Studio 里启用 "Studio as MCP Server"）
```

要点：

- **没有 Python、没有浏览器扩展、没有端口转发**。StudioMCP 由引擎以子进程方式拉起，
  引擎随 DSH 生命周期启停。
- 多开 Studio 时，工具需要 `studio_id`；`roblox_list_roblox_studios` 能列出全部实例，
  检测层会验证「真的连上了 Studio」而不是只看到进程在。
- 引擎内置重启与退避：StudioMCP 崩溃会在 1 秒级恢复（实测 kill 后 550ms 回到 ready）。

## 前置要求

| 依赖 | 说明 |
| --- | --- |
| Windows 10/11 | 用 `wscript` 做无窗口启动，目前仅 Windows |
| DeepSeek Harness 0.2.x 桌面版 | 插件宿主 |
| Node.js ≥ 20 | DSH 自带 Node 运行时亦可 |
| Roblox Studio | `StudioMCP.exe` 随 Studio 安装，无需单独下载 |
| （可选）Blender / 3ds Max | 无头建模工具 `dcc_*` 使用 |

Roblox Studio 侧一次性设置：**Assistant AI → … → Manage MCP Servers → Enable Studio as
MCP Server**。不开这个，引擎能起来但 `roblox_list_roblox_studios` 会是空的。

## 安装

### 一条命令（推荐）

```powershell
# 在解压后的插件目录里
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

脚本会自动判断当前 profile 的装载方式：

| 情况 | 行为 |
| --- | --- |
| profile 支持 `dsh.profile.bundles`（0.2.x 默认） | **bundle**：把插件登记进 profile 依赖与 bundles，`node_modules` 下建 junction |
| 老 profile（只有 `cordis.patch.yml`） | **patch**：在 patch 文件里插入 loader 条目（`?m=N` 递增） |

常用参数：`-DryRun` 只看计划、`-Profile <name>` 指定 profile、`-Mode bundle|patch` 强制模式、
`-SkipLink` 不建 junction。重复执行是幂等的；改过 `config` 不会被覆盖。

### 手动安装（bundle）

```yaml
# profile 的 package.json
"dependencies": { "dsh-roblox-blender": "link:C:/path/to/dsh-roblox-Blender" },
"dsh": { "profile": { "bundles": ["dsh-roblox-blender"] } }
```

再在 `node_modules` 下建 junction 指向插件目录。或参考 `cordis.patch.example.yml` 用 patch 方式。

### 卸载

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

清理 profile 依赖/bundles、patch 条目、junction；`-KeepLegacy` 保留 1.x 的 `dsh-zeroscript` 痕迹，
`-KeepLink` 保留 junction，`-DryRun` 只看计划。不会删除插件目录与 Roblox Studio。

## 验证

重启 DSH 后（或等 HMR 重载）：

```powershell
# 1) 插件在不在
curl http://127.0.0.1:<DSH端口>/roblox-blender-version

# 2) 引擎/Studio 状态
curl http://127.0.0.1:<DSH端口>/roblox-blender/api/status

# 3) 不开 DSH 也能自检引擎
node .\core\cli.mjs status
node .\tools\check-engine.mjs
```

端口以 DSH 窗口标题栏/设置里的 Web 地址为准，每次启动可能不同。

### 在插件管理中的显示

插件管理器会读取包内的 `locale/*.json`（标题/描述/详情）与 `icon.svg`：在 **设置 → 插件** 中该插件显示为「Roblox & Blender」，点开详情能看到 `docs/preview.svg` 预览图。这些只是展示元数据，不影响运行时；更新后若列表还是旧样式，重开插件管理页或重启 DSH 即可。

## 使用

Agent 里直接说人话即可，例如：

- “在 Workspace 里放一个红色 Part，然后截个图”
- “把玩家的跳跃高度改成 80，并读一下当前脚本”
- “开启 Play 测试，等 5 秒，把控制台输出给我”

侧栏面板（DSH 左侧栏图标）：

| 按钮 | 作用 |
| --- | --- |
| 启动引擎 | 手动拉起 StudioMCP（正常情况下自动） |
| 重连 | 丢弃当前会话，重新 handshake |
| 检测 Studio | 走完整验证链，返回 verdict + 证据 |
| 打开控制台 | 新标签打开 `/roblox-blender` |

独立控制台：左侧工具列表（可搜索）、中间参数表单/JSON、右侧调用记录与截图。

## 配置

在 profile 的 patch 覆盖条目里写（`cordis.patch.example.yml` 有完整示例）：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `autoLaunch` | `true` | 引擎不在时自动拉起 |
| `exposeTools` | `all` | `all` 每个 Studio 工具注册一个 DSH 工具；`generic` 只留 3 个常驻 |
| `toolPrefix` | `roblox_` | DSH 工具名前缀 |
| `toolCallTimeoutMs` | `120000` | 单次工具调用超时 |
| `statusPollMs` | `5000` | 状态轮询间隔 |
| `studioMcpPath` | 自动 | Studio 装在非默认位置时指向 `StudioMCP.exe` 或其版本目录 |
| `logLevel` | `info` | `debug` / `info` / `warn` / `error` |
| `blender` / `max` / `zbrush` | 自动 | DCC 可执行文件路径 |
| `openCloudKey` | — | Open Cloud 上传密钥（建议用环境变量 `ROBLOX_OPEN_CLOUD_KEY`） |
| `creatorUserId` / `creatorGroupId` | — | 资产归属 |
| `licenseKey` | — | 2.x 商业版许可证 token（见 [docs/LICENSING.md](docs/LICENSING.md)） |

## 工具

- **常驻**：`roblox_status`、`roblox_list_tools`、`roblox_call`（通用调用入口）。
- **Studio 工具**（`exposeTools: all` 时逐个注册，约 30+）：`execute_luau`、`script_read`/
  `script_search`/`multi_edit`、`search_game_tree`、`inspect_instance`、`get_studio_state`、
  `get_console_output`、`start_stop_play`、`screen_capture`、`run_code`、`insert_asset`、
  `search_asset`、`upload_image`、`generate_mesh`/`generate_texture`/`generate_material`、
  `character_navigation`、`list_roblox_studios` 等。具体以 `roblox_list_tools` 返回为准
  （Roblox 会随 Studio 版本增删工具）。
- **DCC**（可选）：`dcc_status`、`dcc_blender`、`dcc_max`、`dcc_upload_to_roblox`。

## 从 1.x 升级

1.x 的 id 是 `dsh-zeroscript`（更早名 `mspd-ms`），运行时依赖 ZeroScript-Free 的 Python
bridge。直接再跑一遍 `install.ps1` 即可：它会把旧依赖/旧 bundles/旧 patch 条目迁移到
`dsh-roblox-blender`，保留 `config`（包括 `openCloudKey`、`creatorUserId`），删掉旧 junction。
ZeroScript-Free 目录可以继续留在硬盘上（v2 不再读它），也可以删掉。

## 排错

**引擎起不来**

```powershell
node .\tools\check-engine.mjs        # StudioMCP 在不在
node .\core\cli.mjs status --json    # 引擎状态
Get-Content .\logs\startup.log -Tail 50
Get-Content .\logs\studio-core.log -Tail 50
```

**Studio 连上但工具里没有 Studio 名称**

Studio 侧没启用 MCP：Assistant AI → … → Manage MCP Servers → Enable Studio as MCP Server。

**控制台 404**

插件没加载：重启 DSH；bundle 模式检查 profile 的 `dsh.profile.bundles`，patch 模式检查
`?m=N` 条目。`/roblox-blender-version` 是判断插件是否加载的最快方式。

**改代码不生效**

HMR 队列偶尔会卡在旧实例释放：改 patch 的 `?m=N`（+1）或重启 DSH。引擎重启也可能需要
`bridge.restart()`（控制台「重连」按钮）。

## 开发与测试

```bash
npm test          # 离线：detect/client/multiserver/robloxUpload/profile-config/licensing/core
npm run test:live # 需要真实 DSH/Studio：bridge/routes
npm run core -- status          # 直接跑引擎 CLI
node tools/build-dist.mjs       # 产出闭源发行包 dist/
```

约定：引擎层（`core/`）不 import DSH 任何内部包，可以脱离 DSH 单独测试；`lib/` 只做
门面、路由与 UI 适配。协议细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 闭源与许可

2.x 运行时（`core/` + `lib/`）为原创实现，按商业闭源方式分发；本仓库的 MIT 许可对应
已发布的 1.x 历史代码。签发与构建流程见 [docs/LICENSING.md](docs/LICENSING.md)。

- 不包含、不分发 Roblox 的 `StudioMCP.exe`（随 Roblox Studio 安装，本机调用）；
- 不复用 ZeroScript-Free 的代码（仅作为生态上游致谢）；
- "Roblox" 为 Roblox Corporation 商标，本项目与 Roblox 无官方关联。

## 致谢

- [ZeroScript-Free](https://github.com/sebattfg/ZeroScript-Free)（GPL-3.0）：1.x 的通道
  来自这个项目，2.x 的协议探索也参考了它的公开行为；
- [DeepSeek Harness](https://github.com/deepseek-ai)：插件宿主；
- Roblox Studio 自带的官方 MCP 服务器 `StudioMCP.exe`。

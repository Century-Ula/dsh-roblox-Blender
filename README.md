# dsh-Roblox-Blender（dsh-roblox-blender 2.0.1）

> 用 DSH Agent 直接驱动 Roblox Studio，可选联动 Blender / 3ds Max 做无头建模。2.x 底层换成自研 StudioCore 引擎。

## 功能说明

装上后 Agent 里会多出一组 `roblox_*` 工具：读写脚本、遍历场景树、执行 Luau、截图、Play 测试、资产上传、角色导航，以及可选的 `dcc_blender` / `dcc_max` 无头建模与 `dcc_upload_to_roblox`、`dcc_status`。2.x 起不再依赖 ZeroScript-Free、不需要 Python、不需要浏览器扩展，只通过 MCP stdio 与 Roblox Studio 自带的 `StudioMCP.exe` 通信。附带三件套：DSH 左侧栏面板「dsh-Roblox-dev」（看引擎与 Studio 状态并一键启动）、独立控制台网页 `<DSH Web 地址>/roblox-blender`（浏览器里直接调任意 Studio 工具）、无窗口自动启动（打开 DSH 即在后台静默拉起引擎，关 DSH 即退出）。2.0.1 补齐插件管理元数据：`locale/{en,zh,zh-CN}.json`、`icon.svg`、`docs/DETAIL*.md`、`docs/preview.svg`，安装后在「设置 → 插件」里显示标题、描述、图标与详情预览，而不是一行光秃秃的 `link:`。

## 安装方式

要求 **Windows**、**Node.js ≥ 20**、**Roblox Studio**（开启 Studio 自带的 MCP 服务）。推荐用自带安装器：

```powershell
cd zs-plugin
powershell -ExecutionPolicy Bypass -File ./install.ps1 -Profile desktop
```

安装器参数：`-Profile`（默认 `desktop`）、`-DshHome`（默认 `$env:USERPROFILE/.dsh`）、`-Mode auto|bundle|patch`（默认 `auto`）、`-SkipLink`、`-DryRun`（只打印将写入的内容）。也可以直接用 `tools/profile-config.mjs` 改 profile，例如：

```bash
node tools/profile-config.mjs add --dir C:/Users/你的用户名/.dsh/profiles/desktop --name dsh-roblox-blender --path C:/SSP/E/zs-plugin --dry-run
```

装完重启 DSH，再按 F5 刷新页面。打包产物 `dsh-roblox-blender-2.0.1.zip` 由 `node tools/build-dist.mjs` 生成，随本仓库 Release 附件发布（下载：https://github.com/Century-Ula/dsh-roblox-blender/releases/tag/v2.0.1）；本地副本在 `C:/SSP/E/releases/dsh-roblox-blender-2.0.1.zip`。

## 使用方法

不装 Studio 也能跑的最小自检（检验引擎自动探测逻辑）：

```bash
cd zs-plugin
node tools/verify-detect.mjs
```

本机实测输出含：

```json
"verified": true
```

接上 Studio 后：打开 `<DSH Web 地址>/roblox-blender` 即控制台网页；自检接口 `<DSH Web 地址>/roblox-blender-version` 应返回 JSON；在会话里直接调 `roblox_execute_luau`、`roblox_search_game_tree`、`roblox_screen_capture` 等工具。

## 配置项说明

`cordis.patch.yml` 的 `config` 为空对象（`config: {}`），默认无需任何配置键即可工作。可调项集中在三处：

| 位置 | 键 / 参数 | 说明 |
| --- | --- | --- |
| `install.ps1` | `-Profile` | DSH profile 名，默认 `desktop` |
| `install.ps1` | `-DshHome` | DSH 主目录，默认 `$env:USERPROFILE/.dsh` |
| `install.ps1` | `-Mode` | `auto` 自动选择 / `bundle` 走 bundle / `patch` 手写 patch 行 |
| `install.ps1` | `-SkipLink` | 跳过 `node_modules` 软链（已手工 link 时用） |
| `install.ps1` | `-DryRun` | 只打印将写入内容，不落盘 |
| `tools/profile-config.mjs` | `status` / `add` / `rename` / `remove` | 只改 profile 的 `package.json`，不动其他文件；退出码 0 成功、2 用法错、3 找不到 `package.json`、4 JSON 非法 |
| `cordis.patch.yml` | `config` | 当前为空，留作后续扩展 |

## 版本与更新记录

- **2.0.1（2026-11-24）**：新增 DSH 插件管理元数据 `locale/{en,zh,zh-CN}.json`、`icon.svg`、`docs/DETAIL*.md`、`docs/preview.svg`。
- **2.0.0（2026-11-22）**：移除 ZeroScript-Free 运行时，改为通过自研 **StudioCore** 引擎直接用 MCP 与 Roblox 的 `StudioMCP.exe` 通信。
- **1.x**：基于 ZeroScript-Free 的旧架构，历史截图与控制台说明保留在上游 Release。
- 完整记录见 `CHANGELOG.md`；旧版说明全文保留在 `docs/README.full.md`。

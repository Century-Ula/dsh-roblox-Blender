# dsh-Roblox-Blender · Roblox Studio 与 DCC 控制插件 — 中文介绍

## 1. 它是什么
这是一个让 DeepSeek Harness Agent 直接驱动 Roblox Studio，并可选联动 Blender / 3ds Max 做无头建模的插件。2.x 采用自研 StudioCore 引擎，通过 MCP 与 Roblox Studio 自带的 StudioMCP 通信，提供 30+ Studio 工具、DCC 构建与 Web 控制台。

## 2. 主要功能
1. 通过 StudioCore 与 StudioMCP 在 Roblox Studio 中执行 30 多个工具操作。
2. 可选调用 Blender / 3ds Max 进行无头建模和资源构建。
3. 包含语言资源、工具脚本、Web 控制台与安装/卸载脚本。
4. 由 DSH Agent 从会话中驱动，并保留工作室配置与权限边界。

## 3. 环境与依赖
需要 DeepSeek Harness 与 Node.js ≥ 20；目标机器需安装支持 Studio MCP/StudioCore 的 Roblox Studio。插件不依赖第三方 npm 运行时包，归档包含 lib/、core/、locale/、tools/、安装与卸载脚本及 cordis 配置。

## 4. 安装
下载 dsh-roblox-blender-2.0.2.zip 并解压，按 README 运行 install.ps1 配置插件与 Studio 连接，再在 DSH 中加载启用。卸载或恢复时使用对应脚本；不要提交本机生成的私有配置。

## 5. 使用方式
在 DSH 会话中调用插件提供的 Studio 与 DCC 工具，通过 StudioCore 操作已连接的 Roblox Studio；需要 Blender / 3ds Max 时先按 README 配置外部应用。用户可打开随包 Web 控制台查看状态。

## 6. 发布包与校验
当前发布版本为 **2.0.2**。发布文件包括 `dsh-roblox-blender-2.0.2.zip`、SHA-256 校验文件和构建元数据；可在仓库的 `releases/` 目录及本版本 GitHub Release 附件中获取。下载后请核对校验值。

## 7. 兼容性与边界
Roblox Studio、Blender 与 3ds Max 都是外部应用，不由本包安装；缺少对应宿主或连接配置时相关工具不可用。本版本 2.0.2 仅更新双语版本说明、发布包与校验，控制功能不变。

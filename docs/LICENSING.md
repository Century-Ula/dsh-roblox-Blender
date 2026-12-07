# 闭源与许可策略（StudioCore 2.x）

> 本文是 v2 阶段的设计说明，不是法律意见。上线付费版前建议让律师过一遍
> EULA 与 Roblox 平台政策（尤其是 Roblox 的 MCP / Studio 使用条款）。

## 1. 这次改造改变了什么

v1.x 的运行时依赖 **ZeroScript-Free**（GPL-3.0-or-later）的 `bridge.py`、
`launch_studio_mcp.py`、`start.bat` 和浏览器扩展。v2 起这些全部不再使用：

| 组件 | v1.x | v2.x |
| --- | --- | --- |
| 与 Studio 的通道 | ZeroScript `bridge.py`（Python，GPL） | `core/mcp/*` 自研 MCP stdio 客户端（原创） |
| 启动器 | `launch_studio_mcp.py`（GPL） | `core/discovery.js` 直接发现并启动 `StudioMCP.exe` |
| 浏览器扩展 | 需要，GPL | 不需要 |
| Python | 需要 3.9+ | 不需要 |
| 与 Studio 通信的二进制 | Roblox 官方 `StudioMCP.exe` | 同左（随 Roblox Studio 安装，**不随插件分发**） |

`StudioMCP.exe` 是 Roblox Studio 自带的官方组件，插件只在本机拉起它、通过
stdio 说话，既不分发也不修改它——这一步不属于 ZeroScript，因此不影响闭源。

## 2. 许可模型（离线、无服务器）

```
license token = base64url(payload) + "." + base64url(ed25519(signature))
payload = { v:1, sub:"客户名", plan:"pro"|"trial"|..., iat, exp, fp? }
```

- 验证只需要**公钥**（编译进 `core/licensing.js` 的 `LICENSE_PUBLIC_KEY`）——
  没有网络、没有许可证服务器，因此不会因为服务器挂掉而误伤用户。
- `fp` 是机器指纹（Windows `MachineGuid` 的哈希）；`--machine` 签发的许可证
  只能在那台机器上用，换机需要重新签发。
- 未配置公钥的开发构建会显示 `unlicensed`，功能不锁定，方便自用与联调。

### 签发流程（你自己保留私钥）

```powershell
# 第一次：生成一对密钥（私钥放 %USERPROFILE%\.studio-core\，绝不进仓库）
node tools/license-gen.mjs keygen

# 把公钥嵌进构建（或手动粘贴到 core/licensing.js 的 LICENSE_PUBLIC_KEY）
node tools/build-dist.mjs --public-key $env:USERPROFILE\.studio-core\license-public.pem

# 给客户签发（--machine 绑定他机器的指纹；客户用 fingerprint 命令拿到指纹）
node tools/license-gen.mjs issue --key $env:USERPROFILE\.studio-core\license-private.pem `
  --subject "客户名" --plan pro --days 365 --machine

# 支持排查
node tools/license-gen.mjs verify --token "<token>" --public $env:USERPROFILE\.studio-core\license-public.pem
```

客户侧配置（profile 的 `cordis.patch.yml` 覆盖条目）：

```yaml
config:
  licenseKey: "<token>"
```

或环境变量 `STUDIO_CORE_LICENSE`。

## 3. 分发方式

- `node tools/build-dist.mjs` 产出 `dist/dsh-roblox-blender-<version>/` 与同名 zip；
  只包含运行时文件（`lib/`、`core/`、`docs/`、安装脚本、README），**不含**
  `tests/`、`tools/license-gen.mjs`（签发工具）、`tools/screenshot.mjs` 等。
- 客户安装：解压 → `install.ps1`（bundle 或 patch 模式，自动判断）→ 重启 DSH。
- 2.x 的源码建议放在**私有仓库**；公开仓库 `Century-Ula/dsh-roblox-Blender`
  保留 v1.3.0（MIT）作为历史版本，并在 README 顶部注明“2.x 起闭源、此仓库
  不再更新运行时”。这样既不违反已发布的 MIT 授权，也不把新实现公开。
- 已发布的 v1.3.0 用户可以继续使用；也可以按公告升级到付费 2.x 构建。

## 4. 现实预期

- Node 插件以 ES 模块形式从磁盘加载，客户能看到 `lib/`/`core/` 的源码。
  许可是**诚信闸门**，不是防破解。真正的防护只能靠持续的更新与服务价值，
  而不是混淆（这也是很多商业 DSH 插件的现实做法）。
- 不要把 Roblox 的 `StudioMCP.exe`、Roblox 的图标/商标打包进发行物；文案里
  使用 “Roblox Studio” 属于描述性引用，不要暗示与 Roblox 官方合作或背书。
- ZeroScript-Free 的 GPL 只约束它自己的代码；我们与它没有代码复用关系，
  仅保留“上游项目”致谢链接（README/ARCHITECTURE 里）。

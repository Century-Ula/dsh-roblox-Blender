# dsh-Roblox-Blender · Roblox Studio and DCC Control Plugin — English Introduction

## 1. What it is
This plugin lets a DeepSeek Harness agent drive Roblox Studio and optionally coordinate headless modelling in Blender / 3ds Max. Version 2.x uses the original StudioCore engine, speaking MCP to StudioMCP shipped with Roblox Studio, with 30+ Studio tools, headless DCC builds and a web console.

## 2. Key features
1. Runs 30+ Studio tools through StudioCore and StudioMCP.
2. Optionally invokes Blender / 3ds Max for headless modelling and asset builds.
3. Includes locale resources, tool scripts, a web console and install/uninstall scripts.
4. Driven by a DSH agent from a session while respecting Studio configuration and permission boundaries.

## 3. Requirements and dependencies
Requires DeepSeek Harness and Node.js ≥ 20. The target machine needs Roblox Studio with Studio MCP/StudioCore support. The plugin has no third-party npm runtime dependencies; the archive includes lib/, core/, locale/, tools/, install/uninstall scripts and cordis configuration.

## 4. Installation
Download and extract dsh-roblox-blender-2.0.2.zip, run install.ps1 as described in README to configure the plugin and Studio connection, then load/enable it in DSH. Use the corresponding script for removal or rollback, and never commit locally generated private configuration.

## 5. Usage
Use the plugin’s Studio and DCC tools from a DSH session to operate the connected Roblox Studio through StudioCore. Configure Blender / 3ds Max as described in README when needed, and use the bundled web console to inspect status.

## 6. Package and verification
The current release version is **2.0.2**. Release files include `dsh-roblox-blender-2.0.2.zip`, a SHA-256 checksum sidecar and build metadata. They are available in the repository’s `releases/` directory and as assets of this version’s GitHub Release. Verify checksums after download.

## 7. Compatibility and limitations
Roblox Studio, Blender and 3ds Max are external applications and are not installed by this package; tools are unavailable without the host or connection configuration. Version 2.0.2 updates bilingual release notes, packaging and checks only; control behavior is unchanged.

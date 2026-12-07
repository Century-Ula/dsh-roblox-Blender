// SPDX-License-Identifier: MIT
/**
 * Does this machine have everything StudioCore needs?
 *
 * Checks the two facts the plugin depends on at runtime:
 *   1. Roblox Studio is installed, and its bundled StudioMCP.exe is present
 *      (StudioCore launches that binary - it is not downloaded or redistributed).
 *   2. The engine module graph loads (no missing files).
 *
 * Read-only; launches nothing. Used by install.ps1 and by hand:
 *
 *   node tools/check-engine.mjs [--json]
 */
import { discover, summarize } from '../core/discovery.js'

const wantJson = process.argv.includes('--json')

let result
try {
  result = await discover()
} catch (error) {
  console.error(`StudioCore discovery failed: ${error?.message ?? error}`)
  process.exit(1)
}

const summaryText = summarize(result)
const report = {
  ok: result.ok,
  mcpExe: result.mcpExe || null,
  studioExe: result.studioExe || null,
  version: result.version || null,
  versionDir: result.versionDir || null,
  summary: summaryText,
  searched: result.searched || [],
  installs: result.all?.length ?? 0,
}

if (wantJson) {
  console.log(JSON.stringify(report, null, 2))
} else if (report.ok) {
  console.log(`StudioMCP: ${report.mcpExe}`)
  console.log(`Roblox Studio: ${report.studioExe}`)
  console.log(`Version: ${report.version || '(unknown)'}`)
  console.log(`Summary: ${summaryText}`)
} else {
  console.error(`StudioMCP not found: ${summaryText}`)
  console.error('Install Roblox Studio (StudioMCP.exe ships with it), then run this again.')
  for (const dir of (report.searched || []).slice(0, 8)) console.error(`  searched: ${dir}`)
  process.exit(1)
}

// StudioCore discovery - locate Roblox Studio and its official StudioMCP.exe.
//
// We never bundle Roblox binaries. We only look at the user's existing Roblox
// installation and hand the official StudioMCP.exe path to the lifecycle code.
// Deliberately independent of any wrapper used by other projects.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const MCP_EXE_NAME = 'StudioMCP.exe'
export const STUDIO_EXE_NAMES = ['RobloxStudioBeta.exe', 'RobloxStudio.exe']

const CACHE_TTL_MS = 30_000
let cache = null

function exists(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function dirEntries(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

// Candidate roots that contain one directory per installed Studio version.
export function versionRoots(env = process.env, platform = process.platform) {
  if (platform === 'darwin') {
    // macOS: the official MCP binary ships inside the app bundle on recent
    // builds; the exact layout varies, so keep a small list of likely places.
    const home = env.HOME || os.homedir()
    return [
      '/Applications/RobloxStudio.app/Contents/MacOS',
      path.join(home, 'Applications', 'RobloxStudio.app', 'Contents', 'MacOS'),
    ]
  }
  const roots = []
  const local = env.LOCALAPPDATA
  if (local) roots.push(path.join(local, 'Roblox', 'Versions'))
  for (const key of ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432']) {
    const value = env[key]
    if (value) roots.push(path.join(value, 'Roblox', 'Versions'))
  }
  return [...new Set(roots)]
}

function listCandidates(env, platform) {
  const found = []
  const seen = new Set()
  for (const root of versionRoots(env, platform)) {
    for (const name of dirEntries(root)) {
      const dir = path.join(root, name)
      const key = dir.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      let stat
      try {
        stat = fs.statSync(dir)
      } catch {
        continue
      }
      if (!stat.isDirectory()) continue
      const mcpExe = path.join(dir, MCP_EXE_NAME)
      const studioExe =
        STUDIO_EXE_NAMES.map((exe) => path.join(dir, exe)).find(exists) || null
      found.push({
        root,
        versionDir: dir,
        version: name,
        mcpExe: exists(mcpExe) ? mcpExe : null,
        studioExe,
        mtimeMs: stat.mtimeMs,
      })
    }
  }
  return found
}

// Accept an explicit path: either the StudioMCP.exe itself or the version
// directory that contains it.
function inspectExplicit(target) {
  const absolute = path.resolve(target)
  let stat
  try {
    stat = fs.statSync(absolute)
  } catch {
    return { ok: false, reason: `STUDIO_MCP_PATH does not exist: ${absolute}` }
  }
  if (stat.isDirectory()) {
    const mcpExe = path.join(absolute, MCP_EXE_NAME)
    if (!exists(mcpExe)) {
      return {
        ok: false,
        reason: `STUDIO_MCP_PATH directory has no ${MCP_EXE_NAME}: ${absolute}`,
      }
    }
    const studioExe =
      STUDIO_EXE_NAMES.map((exe) => path.join(absolute, exe)).find(exists) || null
    return {
      ok: true,
      candidate: {
        root: path.dirname(absolute),
        versionDir: absolute,
        version: path.basename(absolute),
        mcpExe,
        studioExe,
        mtimeMs: stat.mtimeMs,
        explicit: true,
      },
    }
  }
  if (path.basename(absolute).toLowerCase() !== MCP_EXE_NAME.toLowerCase()) {
    return {
      ok: false,
      reason: `STUDIO_MCP_PATH must point at ${MCP_EXE_NAME} or a version directory: ${absolute}`,
    }
  }
  return {
    ok: true,
    candidate: {
      root: path.dirname(path.dirname(absolute)),
      versionDir: path.dirname(absolute),
      version: path.basename(path.dirname(absolute)),
      mcpExe: absolute,
      studioExe: null,
      mtimeMs: stat.mtimeMs,
      explicit: true,
    },
  }
}

function compareCandidates(a, b) {
  // Prefer a pair (Studio + MCP) over an MCP-only leftover directory, then the
  // freshest directory, then the lexicographically newest version name.
  const pairA = a.studioExe ? 1 : 0
  const pairB = b.studioExe ? 1 : 0
  if (pairA !== pairB) return pairB - pairA
  if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs
  return String(b.version).localeCompare(String(a.version), 'en', { numeric: true })
}

// discover({ env, platform, explicit, ttlMs, force })
// -> { ok:true, mcpExe, studioExe, versionDir, version, searched:[dirs], all:[...] }
// -> { ok:false, reason, searched }
export function discover({
  env = process.env,
  platform = process.platform,
  explicit = env.STUDIO_MCP_PATH,
  ttlMs = CACHE_TTL_MS,
  force = false,
} = {}) {
  const explicitKey = explicit || ''
  if (!force && cache && cache.explicitKey === explicitKey && cache.platform === platform) {
    if (Date.now() - cache.at < ttlMs) return cache.result
  }

  const searched = versionRoots(env, platform)
  let result
  if (explicit) {
    const inspected = inspectExplicit(explicit)
    result = inspected.ok
      ? { ok: true, ...inspected.candidate, searched, all: [inspected.candidate] }
      : { ok: false, reason: inspected.reason, searched }
  } else {
    const candidates = listCandidates(env, platform)
    const usable = candidates
      .filter((candidate) => candidate.mcpExe)
      .sort(compareCandidates)
    if (!usable.length) {
      const withStudio = candidates.filter((candidate) => candidate.studioExe)
      result = {
        ok: false,
        reason: withStudio.length
          ? `Roblox Studio found but ${MCP_EXE_NAME} is missing in its version directory - update or repair Roblox Studio.`
          : `Roblox Studio not found. Install Roblox Studio (${MCP_EXE_NAME} ships with it).`,
        searched,
      }
    } else {
      const chosen = usable[0]
      result = { ok: true, ...chosen, searched, all: usable }
    }
  }

  cache = { at: Date.now(), explicitKey, platform, result }
  return result
}

export function clearDiscoveryCache() {
  cache = null
}

// A short human summary of what discovery found, safe to show in diagnostics.
export function summarize(discovery) {
  if (!discovery) return 'not scanned yet'
  if (!discovery.ok) return `not found: ${discovery.reason}`
  const paired = discovery.studioExe ? 'paired with Roblox Studio' : 'MCP-only directory'
  return `${discovery.mcpExe} (${discovery.version}, ${paired})`
}

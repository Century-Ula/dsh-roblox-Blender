#!/usr/bin/env node
/**
 * profile-config.mjs — edit a DSH profile's package.json without touching
 * anything else.
 *
 * DSH >= 0.2 loads third-party plugins as *bundles* declared in the profile:
 *
 *   "dependencies": { "dsh-roblox-blender": "link:C:/Tools/dsh-roblox-blender" },
 *   "dsh": { "profile": { "bundles": ["dsh-roblox-blender"] } }
 *
 * There is no `jq` on a stock Windows box and PowerShell 5.1's JSON handling
 * reshapes the file, so the PowerShell installer shells out to this script.
 *
 * Commands (all print one line of JSON on stdout):
 *
 *   status  --dir <profileDir>
 *   add     --dir <profileDir> --name <pkg> --path <pluginDir> [--dry-run]
 *   rename  --dir <profileDir> --from <old> --to <new> --path <pluginDir> [--dry-run]
 *   remove  --dir <profileDir> --name <pkg> [--dry-run]
 *
 * Exit codes: 0 ok, 2 usage, 3 no package.json, 4 bad package.json.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    if (key === 'dry-run') { out.dryRun = true; continue }
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) {
      out[key] = true
      continue
    }
    out[key] = value
    i++
  }
  return out
}

function fail(code, message, extra) {
  process.stdout.write(JSON.stringify({ ok: false, code, error: message, ...(extra || {}) }) + '\n')
  process.exit(code)
}

function readProfile(dir) {
  if (!dir) fail(2, 'missing --dir <profileDir>')
  const file = path.join(dir, 'package.json')
  if (!existsSync(file)) fail(3, 'profile has no package.json', { file })
  let json
  try {
    json = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(4, `invalid JSON in ${file}: ${error.message}`, { file })
  }
  return { dir, file, json }
}

/** `link:` target for a plugin directory, in a form DSH accepts on Windows. */
function linkSpec(pluginDir) {
  if (!pluginDir) fail(2, 'missing --path <pluginDir>')
  if (!existsSync(path.join(pluginDir, 'package.json'))) {
    fail(2, `not a plugin directory (no package.json): ${pluginDir}`)
  }
  // DSH resolves `link:` specs itself; forward slashes keep the JSON free of
  // backslash-escaping surprises and work on every platform.
  return 'link:' + path.resolve(pluginDir).replace(/\\/g, '/')
}

function bundlesOf(json) {
  const profile = json.dsh && json.dsh.profile
  if (!profile || !Array.isArray(profile.bundles)) return null
  return profile.bundles
}

function writeProfile({ file, json }, next, dryRun) {
  const text = JSON.stringify(next, null, 2) + '\n'
  if (!dryRun) writeFileSync(file, text, 'utf8')
  return text
}

function add(args) {
  const { dir, file, json } = readProfile(args.dir)
  const name = args.name
  if (!name) fail(2, 'missing --name <pkg>')
  const spec = linkSpec(args.path)
  const next = JSON.parse(JSON.stringify(json))
  next.dependencies = next.dependencies || {}
  const before = next.dependencies[name]
  next.dependencies[name] = spec
  let bundleAdded = false
  const bundles = bundlesOf(next)
  if (bundles) {
    if (!bundles.includes(name)) { bundles.push(name); bundleAdded = true }
  }
  writeProfile({ file, json: next }, next, args.dryRun)
  return {
    ok: true, command: 'add', file, name,
    dependency: spec, previousDependency: before || null,
    bundlesPresent: Boolean(bundles), bundleAdded,
    changed: before !== spec || bundleAdded, dryRun: Boolean(args.dryRun),
  }
}

function rename(args) {
  const { file, json } = readProfile(args.dir)
  const from = args.from
  const to = args.to
  if (!from || !to) fail(2, 'rename needs --from <old> --to <new>')
  const spec = linkSpec(args.path)
  const next = JSON.parse(JSON.stringify(json))
  next.dependencies = next.dependencies || {}
  const hadOld = Object.prototype.hasOwnProperty.call(next.dependencies, from)
  const previousDependency = hadOld ? next.dependencies[from] : null
  if (hadOld) delete next.dependencies[from]
  next.dependencies[to] = spec
  let bundleChanged = false
  const bundles = bundlesOf(next)
  if (bundles) {
    const hadFrom = bundles.includes(from)
    const hadTo = bundles.includes(to)
    const kept = bundles.filter((entry) => entry !== from)
    if (!kept.includes(to)) kept.push(to)
    bundleChanged = hadFrom || !hadTo
    next.dsh.profile.bundles = kept
  }
  writeProfile({ file, json: next }, next, args.dryRun)
  return {
    ok: true, command: 'rename', file, from, to,
    hadOld, previousDependency, dependency: spec,
    bundlesPresent: Boolean(bundles), bundleChanged, dryRun: Boolean(args.dryRun),
  }
}

function remove(args) {
  const { file, json } = readProfile(args.dir)
  const name = args.name
  if (!name) fail(2, 'missing --name <pkg>')
  const next = JSON.parse(JSON.stringify(json))
  let dependency = null
  if (next.dependencies && Object.prototype.hasOwnProperty.call(next.dependencies, name)) {
    dependency = next.dependencies[name]
    delete next.dependencies[name]
  }
  let bundlesRemoved = 0
  const bundles = bundlesOf(next)
  if (bundles) {
    const kept = bundles.filter((entry) => entry !== name)
    bundlesRemoved = bundles.length - kept.length
    next.dsh.profile.bundles = kept
  }
  writeProfile({ file, json: next }, next, args.dryRun)
  return {
    ok: true, command: 'remove', file, name, dependency,
    bundlesPresent: Boolean(bundles), bundlesRemoved,
    changed: Boolean(dependency) || bundlesRemoved > 0, dryRun: Boolean(args.dryRun),
  }
}

function status(args) {
  const { file, json } = readProfile(args.dir)
  const bundles = bundlesOf(json)
  const dep = json.dependencies || {}
  return {
    ok: true, command: 'status', file,
    name: json.name || null,
    bundleSupport: Boolean(bundles),
    bundles: bundles || [],
    dependencies: Object.fromEntries(
      Object.entries(dep).filter(([key]) => key === args.name || !args.name),
    ),
    pluginDependency: args.name ? (dep[args.name] || null) : null,
    pluginInBundles: args.name && bundles ? bundles.includes(args.name) : false,
  }
}

const args = parseArgs(process.argv.slice(2))
const command = args._[0]
let result
if (command === 'status') result = status(args)
else if (command === 'add') result = add(args)
else if (command === 'rename') result = rename(args)
else if (command === 'remove') result = remove(args)
else fail(2, `unknown command: ${command || '(none)'}`, { commands: ['status', 'add', 'rename', 'remove'] })
process.stdout.write(JSON.stringify(result) + '\n')

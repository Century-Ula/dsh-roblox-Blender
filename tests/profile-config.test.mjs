/**
 * tests/profile-config.test.mjs
 *
 * The PowerShell installers shell out to tools/profile-config.mjs to edit a
 * profile's package.json without reshaping it. These checks pin the contract:
 * one line of JSON on stdout, the right exit codes, no writes on --dry-run.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')
const helper = path.join(pluginDir, 'tools', 'profile-config.mjs')

let failures = 0
let checks = 0
function check(name, ok, detail) {
  checks++
  if (ok) {
    console.log(`[PASS] ${name}${detail === undefined ? '' : `  ${detail}`}`)
  } else {
    failures++
    console.log(`[FAIL] ${name}${detail === undefined ? '' : `  ${detail}`}`)
  }
}

const root = mkdtempSync(path.join(tmpdir(), 'dsh-profile-config-'))
const profileDir = path.join(root, 'desktop')
mkdirSync(profileDir)
const packageFile = path.join(profileDir, 'package.json')

function writeProfile(json) {
  writeFileSync(packageFile, JSON.stringify(json, null, 2) + '\n', 'utf8')
}

function readProfile() {
  return JSON.parse(readFileSync(packageFile, 'utf8'))
}

function run(...args) {
  const result = spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8' })
  let json = null
  try {
    json = JSON.parse(result.stdout.trim())
  } catch {
    /* keep null so a bad contract shows up as a failed check */
  }
  return { status: result.status, json, stdout: result.stdout, stderr: result.stderr }
}

const legacyProfile = {
  name: 'desktop',
  private: true,
  dependencies: { 'dsh-zeroscript': 'link:C:/Tools/dsh-zeroscript' },
  dsh: { profile: { patchReload: 'live', bundles: ['dsh-zeroscript'] } },
}
writeProfile(legacyProfile)

let r = run('status', '--dir', profileDir)
check('status reports bundle support', r.status === 0 && r.json && r.json.bundleSupport === true, JSON.stringify(r.json && r.json.bundles))
check('status keeps unrelated dependencies', r.status === 0 && r.json && r.json.name === 'desktop')

r = run('add', '--dir', profileDir, '--name', 'dsh-roblox-blender', '--path', pluginDir)
check('add writes a link: dependency', r.json && r.json.dependency === 'link:' + pluginDir.replace(/\\/g, '/'), r.json && r.json.dependency)
check('add appends to dsh.profile.bundles', r.json && r.json.bundleAdded === true)
let saved = readProfile()
check('add persisted both keys', saved.dependencies['dsh-roblox-blender'] !== undefined && saved.dsh.profile.bundles.includes('dsh-roblox-blender'))
check('add left the legacy dependency alone', saved.dependencies['dsh-zeroscript'] !== undefined)

r = run('add', '--dir', profileDir, '--name', 'dsh-roblox-blender', '--path', pluginDir)
check('add is idempotent', r.json && r.json.changed === false)

const before = readFileSync(packageFile, 'utf8')
r = run('add', '--dir', profileDir, '--name', 'another-plugin', '--path', pluginDir, '--dry-run')
check('--dry-run reports the change', r.json && r.json.changed === true && r.json.dryRun === true)
check('--dry-run does not write', readFileSync(packageFile, 'utf8') === before)

r = run('rename', '--dir', profileDir, '--from', 'dsh-zeroscript', '--to', 'dsh-roblox-blender', '--path', pluginDir)
saved = readProfile()
check('rename drops the legacy dependency', saved.dependencies['dsh-zeroscript'] === undefined)
check('rename drops the legacy bundle entry', !saved.dsh.profile.bundles.includes('dsh-zeroscript'))
check('rename keeps exactly one new bundle entry', saved.dsh.profile.bundles.filter((entry) => entry === 'dsh-roblox-blender').length === 1)

r = run('remove', '--dir', profileDir, '--name', 'dsh-roblox-blender')
saved = readProfile()
check('remove deletes dependency and bundle entry', saved.dependencies['dsh-roblox-blender'] === undefined && !saved.dsh.profile.bundles.includes('dsh-roblox-blender'))

r = run('status', '--dir', path.join(root, 'nope'))
check('missing package.json exits 3', r.status === 3 && r.json && r.json.ok === false, r.json && r.json.error)

writeFileSync(packageFile, '{ not json', 'utf8')
r = run('status', '--dir', profileDir)
check('invalid JSON exits 4', r.status === 4 && r.json && r.json.ok === false, r.json && r.json.error)

r = run('bogus', '--dir', profileDir)
check('unknown command exits 2', r.status === 2 && r.json && r.json.ok === false)

rmSync(root, { recursive: true, force: true })

console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures > 0) {
  console.log('SOME CHECKS FAILED')
  process.exit(1)
}
console.log('ALL PASS')

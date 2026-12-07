#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Build the distributable (closed-source) drop of StudioCore.
 *
 *   node tools/build-dist.mjs [--out dist] [--public-key license-public.pem] [--no-zip]
 *
 * What it does:
 *   1. copies the runtime files the plugin needs (no tests, no vendor tooling);
 *   2. embeds the vendor license public key into core/licensing.js;
 *   3. writes BUILD_INFO.json (version, build time, hashes);
 *   4. zips the result as dist/dsh-roblox-blender-<version>.zip.
 *
 * The distribution is intentionally *not* a single bundled blob: DSH loads ES
 * modules from disk, so the files stay readable to the customer. Licensing is
 * an honest-use gate, not copy protection - see docs/LICENSING.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'

const root = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const args = process.argv.slice(2)
function arg(name, fallback = null) {
  const i = args.indexOf(`--${name}`)
  if (i === -1) return fallback
  const next = args[i + 1]
  return next && !next.startsWith('--') ? next : true
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version
const outDir = path.resolve(root, typeof arg('out') === 'string' ? arg('out') : 'dist')
const stage = path.join(outDir, `dsh-roblox-blender-${version}`)
const zipPath = `${stage}.zip`

const COPY = [
  'package.json',
  'lib',
  'core',
  'locale',
  'icon.svg',
  'docs',
  'tools/check-engine.mjs',
  'tools/profile-config.mjs',
  'tools/verify-detect.mjs',
  'install.ps1',
  'uninstall.ps1',
  'README.md',
  'README.en.md',
  'CHANGELOG.md',
  'LICENSE',
  'cordis.patch.yml',
  'cordis.patch.example.yml',
]

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

fs.rmSync(stage, { recursive: true, force: true })
fs.mkdirSync(stage, { recursive: true })

const copied = []
for (const rel of COPY) {
  const from = path.join(root, rel)
  if (!fs.existsSync(from)) {
    console.error(`missing: ${rel}`)
    process.exit(1)
  }
  const to = path.join(stage, rel)
  fs.cpSync(from, to, { recursive: true })
  copied.push(rel)
}

// Embed the vendor public key (the empty default = dev build, licensing disabled).
const keyPath = arg('public-key')
const licensingPath = path.join(stage, 'core', 'licensing.js')
let licensing = fs.readFileSync(licensingPath, 'utf8')
if (typeof keyPath === 'string') {
  const pem = fs.readFileSync(path.resolve(root, keyPath), 'utf8').trim().replace(/\r\n/g, '\n')
  if (!licensing.includes("export const LICENSE_PUBLIC_KEY = ''")) {
    console.error('core/licensing.js no longer has the empty LICENSE_PUBLIC_KEY placeholder')
    process.exit(1)
  }
  licensing = licensing.replace("export const LICENSE_PUBLIC_KEY = ''", `export const LICENSE_PUBLIC_KEY = ${JSON.stringify(pem)}`)
  fs.writeFileSync(licensingPath, licensing)
  console.log('embedded vendor license public key')
} else {
  console.warn('no --public-key given: this build reports "unlicensed" (fine for dev)')
}

const info = {
  name: pkg.name,
  version,
  engine: 'studio-core',
  builtAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  files: copied,
  licensePublicKeyEmbedded: typeof keyPath === 'string',
  sha256: {
    'lib/index.js': sha256(path.join(stage, 'lib', 'index.js')),
    'core/core.js': sha256(path.join(stage, 'core', 'core.js')),
    'core/mcp/session.js': sha256(path.join(stage, 'core', 'mcp', 'session.js')),
  },
}
fs.writeFileSync(path.join(stage, 'BUILD_INFO.json'), `${JSON.stringify(info, null, 2)}\n`)

if (!arg('no-zip')) {
  try {
    fs.rmSync(zipPath, { force: true })
    execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${zipPath}' -Force`],
      { stdio: 'inherit' }
    )
  } catch (error) {
    console.error(`zip failed (the folder is still usable): ${error.message}`)
  }
}

console.log(`built ${stage}`)
if (fs.existsSync(zipPath)) console.log(`zip:    ${zipPath} (${fs.statSync(zipPath).size} bytes)`)

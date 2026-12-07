#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * Vendor-side license tooling (never shipped to customers).
 *
 *   node tools/license-gen.mjs keygen [--out DIR]
 *       Create an Ed25519 keypair. The private key stays on your machine;
 *       paste the public key into core/licensing.js (LICENSE_PUBLIC_KEY) or
 *       pass it to build-dist via --public-key.
 *
 *   node tools/license-gen.mjs issue --key PRIVATE.pem --subject "Name" \
 *        [--plan pro] [--days 365] [--machine] [--fingerprint HEX]
 *       Print a signed license token for a customer.
 *
 *   node tools/license-gen.mjs verify --token TOKEN [--public PUBLIC.pem] [--fingerprint HEX]
 *       Check a token the way the plugin would (useful for support).
 *
 *   node tools/license-gen.mjs fingerprint
 *       Print this machine's fingerprint (what --machine binds a license to).
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { generateKeyPairSync } from 'node:crypto'
import { machineFingerprint, signToken, verifyLicense, LICENSE_VERSION } from '../core/licensing.js'

function usage(code = 0) {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8')
  const doc = text.slice(text.indexOf('/**') + 3, text.indexOf('*/')).replace(/^ \* ?/gm, '')
  console.log(doc.trim())
  process.exit(code)
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) return fallback
  const next = process.argv[i + 1]
  return next && !next.startsWith('--') ? next : true
}

const command = process.argv[2]
if (!command || command === '--help' || command === '-h') usage(command ? 0 : 2)

if (command === 'fingerprint') {
  console.log(machineFingerprint())
  process.exit(0)
}

if (command === 'keygen') {
  const out = arg('out') || path.join(os.homedir(), '.studio-core')
  fs.mkdirSync(out, { recursive: true })
  const privatePath = path.join(out, 'license-private.pem')
  const publicPath = path.join(out, 'license-public.pem')
  if (fs.existsSync(privatePath) && !arg('force')) {
    console.error(`refusing to overwrite ${privatePath} (use --force)`)
    process.exit(2)
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  fs.writeFileSync(privatePath, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 })
  fs.writeFileSync(publicPath, publicKey.export({ format: 'pem', type: 'spki' }))
  console.log(`private key: ${privatePath}`)
  console.log(`public  key: ${publicPath}`)
  console.log('embed the public key in core/licensing.js (LICENSE_PUBLIC_KEY) or pass it to tools/build-dist.mjs --public-key')
  process.exit(0)
}

if (command === 'issue') {
  const keyPath = arg('key')
  const subject = arg('subject')
  if (!keyPath || typeof keyPath !== 'string' || !subject || typeof subject !== 'string') usage(2)
  const privateKey = fs.readFileSync(keyPath, 'utf8')
  const days = Number(arg('days', 365))
  const now = Date.now()
  const payload = {
    v: LICENSE_VERSION,
    sub: subject,
    plan: arg('plan', 'pro'),
    iat: now,
    exp: days > 0 ? now + days * 86_400_000 : null,
  }
  if (arg('machine')) payload.fp = arg('fingerprint', machineFingerprint())
  else if (arg('fingerprint')) payload.fp = arg('fingerprint')
  const token = signToken(payload, privateKey)
  console.log(token)
  process.exit(0)
}

if (command === 'verify') {
  const token = arg('token')
  if (!token || typeof token !== 'string') usage(2)
  const pubPath = arg('public')
  const publicKey = pubPath && typeof pubPath === 'string' ? fs.readFileSync(pubPath, 'utf8') : undefined
  const result = verifyLicense(token, { publicKey, fingerprint: arg('fingerprint') || machineFingerprint() })
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.valid ? 0 : 1)
}

console.error(`unknown command: ${command}`)
usage(2)

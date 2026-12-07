// SPDX-License-Identifier: MIT
/**
 * Offline license tokens for the commercial StudioCore builds.
 *
 * A license is a small signed token: `<base64url(payload)>.<base64url(signature)>`,
 * Ed25519-signed by the vendor key. Verification needs only the public key and
 * the machine fingerprint, so it works with no network and no license server.
 *
 * Tokens are issued by `tools/license-gen.mjs --issue` and checked here.
 */
import { createHash, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import os from 'node:os'

/** Payload version understood by this module. */
export const LICENSE_VERSION = 1

/**
 * Build-time public key. `tools/build-dist.mjs` replaces this empty string with
 * the vendor key; dev builds leave it empty (licensing reported as unlicensed).
 */
export const LICENSE_PUBLIC_KEY = ''

/**
 * Machine fingerprint. MachineGuid is stable across reboots and OS updates on
 * Windows; when it is unavailable we degrade to hostname + user.
 */
export function machineFingerprint() {
  const parts = []
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000,
      })
      const m = /MachineGuid\s+REG_SZ\s+([0-9a-f-]+)/i.exec(out)
      if (m) parts.push(m[1].toLowerCase())
    } catch {
      /* fall through to the weaker fingerprint */
    }
  }
  if (parts.length === 0) {
    parts.push(os.hostname(), os.userInfo().username)
  }
  parts.push(process.platform, process.arch)
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32)
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64url')
}

function unb64url(text) {
  return Buffer.from(text, 'base64url')
}

/**
 * Verify a license token offline.
 *
 * @param {string} token
 * @param {object} [options]
 * @param {string} [options.publicKey] PEM public key (or a raw base64 key)
 * @param {string} [options.fingerprint] current machine fingerprint
 * @param {number} [options.now] verification clock (ms), for tests
 * @returns {{valid:boolean, reason?:string, status:string, payload?:object}}
 */
export function verifyLicense(token, { publicKey, fingerprint, now = Date.now() } = {}) {
  if (!token || typeof token !== 'string') return { valid: false, status: 'absent', reason: 'no license token' }
  if (!publicKey) return { valid: false, status: 'unconfigured', reason: 'no public key configured in this build' }

  const dot = token.lastIndexOf('.')
  if (dot <= 0) return { valid: false, status: 'malformed', reason: 'token is not <payload>.<signature>' }

  let payload
  let signature
  try {
    payload = JSON.parse(unb64url(token.slice(0, dot)).toString('utf8'))
    signature = unb64url(token.slice(dot + 1))
  } catch {
    return { valid: false, status: 'malformed', reason: 'token is not valid base64url JSON' }
  }
  if (payload?.v !== LICENSE_VERSION) {
    return { valid: false, status: 'unsupported', reason: `license version ${payload?.v} is not supported` }
  }

  let key
  try {
    key = createPublicKey(publicKey)
  } catch {
    return { valid: false, status: 'unconfigured', reason: 'public key in this build is invalid' }
  }

  const signed = unb64url(token.slice(0, dot))
  const ok = cryptoVerify(null, signed, key, signature)
  if (!ok) return { valid: false, status: 'signature', reason: 'signature does not match this build key' }

  if (payload.exp && now > payload.exp) {
    return { valid: false, status: 'expired', reason: `expired on ${new Date(payload.exp).toISOString()}`, payload }
  }
  if (payload.fp && fingerprint && payload.fp !== fingerprint) {
    return { valid: false, status: 'wrong-machine', reason: 'license was issued for a different machine', payload }
  }

  return { valid: true, status: 'valid', payload }
}

/**
 * Resolve the effective license from config / environment. Never throws.
 *
 * Precedence: config.licenseKey > STUDIO_CORE_LICENSE.
 * An unconfigured build is reported as `unlicensed` (the development default).
 */
export function resolveLicense({
  config = {},
  publicKey = LICENSE_PUBLIC_KEY,
  fingerprint = machineFingerprint(),
  now = Date.now(),
} = {}) {
  const token = config.licenseKey || process.env.STUDIO_CORE_LICENSE || ''
  if (!token) {
    return { valid: false, status: 'unlicensed', reason: 'no license token set (config.licenseKey or STUDIO_CORE_LICENSE)' }
  }
  return verifyLicense(token, { publicKey, fingerprint, now })
}

/** Sign a payload with an Ed25519 private key (used by tools/license-gen.mjs). */
export function signToken(payload, privateKey) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  return `${b64url(body)}.${b64url(cryptoSign(null, body, privateKey))}`
}

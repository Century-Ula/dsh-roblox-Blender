// SPDX-License-Identifier: MIT
/**
 * Print a non-secret summary of the configured Open Cloud key, and the exact
 * bytes Roblox receives for the x-api-key header.
 *
 * The header length and SHA-256 are enough to prove the key survived the config
 * file and the write path intact - without ever printing the key itself.
 *
 * Run: node tools/key_identity.mjs
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describeApiKey, describeApiKeyBriefly } from '../lib/robloxUpload.js'

const CONFIG = 'C:/Users/admin/.dsh/profiles/desktop/cordis.patch.yml'
const yml = readFileSync(CONFIG, 'utf8')
const match = /openCloudKey:\s*"([^"]+)"/.exec(yml)
if (!match) {
  console.log('no openCloudKey in the config')
  process.exit(1)
}
const key = match[1]

console.log(`header length : ${key.length}`)
console.log(`sha256        : ${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 24)}`)
console.log(`has + or /    : ${/[+/]/.test(key)}`)
console.log(`whitespace    : ${/\s/.test(key)}`)
console.log(`parsed        : ${JSON.stringify(describeApiKey(key))}`)
console.log('')
console.log(describeApiKeyBriefly(key))

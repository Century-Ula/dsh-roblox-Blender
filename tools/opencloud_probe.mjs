// SPDX-License-Identifier: MIT
/**
 * Probe which Open Cloud permissions the configured API key actually has.
 *
 * A 403 with "User not authenticated" is returned for EVERY permission failure,
 * so it cannot tell an unaccepted key apart from a key that merely lacks the
 * Write operation. A read endpoint settles it:
 *
 *   404 -> the key authenticated and the asset simply does not exist
 *   403 -> the key is not being accepted at all (inactive, or IP-restricted)
 *
 * Run: node tools/opencloud_probe.mjs
 */
import { readFileSync } from 'node:fs'

const CONFIG = 'C:/Users/admin/.dsh/profiles/desktop/cordis.patch.yml'
const yml = readFileSync(CONFIG, 'utf8')
const match = /openCloudKey:\s*"([^"]+)"/.exec(yml)
if (!match) {
  console.log('no openCloudKey found in the profile config')
  process.exit(1)
}
const key = match[1]
console.log(`key length: ${key.length}`)
console.log('')

const probe = async (label, url, init = {}) => {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { 'x-api-key': key, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    })
    const body = (await response.text()).slice(0, 150).replace(/\s+/g, ' ')
    console.log(`${String(response.status).padEnd(5)} ${label.padEnd(48)} ${body}`)
    return response.status
  } catch (error) {
    console.log(`ERR   ${label.padEnd(48)} ${error?.cause?.code ?? error?.message}`)
    return 0
  }
}

await probe('GET /assets/v1/assets/1', 'https://apis.roblox.com/assets/v1/assets/1')
await probe('GET /assets/v1/operations/<uuid>', 'https://apis.roblox.com/assets/v1/operations/00000000-0000-0000-0000-000000000000')
await probe('GET /assets/v1/assets?limit=1', 'https://apis.roblox.com/assets/v1/assets?limit=1')

console.log('')
console.log('reading the results:')
console.log('  404 on any row  -> the key authenticated; a 403 there means permissions, not key validity')
console.log('  403 on every row -> the key is not accepted at all (inactive, wrong permission category, or IP-restricted)')

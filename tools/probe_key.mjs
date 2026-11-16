// SPDX-License-Identifier: MIT
/**
 * Fast, side-effect-free check of a Roblox Open Cloud key.
 *
 * Reads a key from a file (never from argv, so it stays out of the process
 * list) and reports three things without creating anything:
 *
 *   identity   - does it decode, whose is it, is it expired
 *   auth       - 401 means Roblox does not recognise the key at all
 *   permission - 403 on a READ means the key is valid but lacks "assets"
 *
 * Run: node tools/probe_key.mjs [path-to-key-file]
 *      (defaults to the key in the profile config)
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describeApiKey, describeApiKeyBriefly } from '../lib/robloxUpload.js'

const CONFIG = 'C:/Users/admin/.dsh/profiles/desktop/cordis.patch.yml'

function loadKey() {
  const file = process.argv[2]
  if (file) return readFileSync(file, 'utf8').trim()
  const yml = readFileSync(CONFIG, 'utf8')
  const match = /openCloudKey:\s*"([^"]+)"/.exec(yml)
  if (!match) throw new Error('no openCloudKey in the profile config')
  return match[1]
}

const key = loadKey()
const info = describeApiKey(key)

console.log('--- identity -------------------------------------------------')
console.log(`length     : ${key.length}`)
console.log(`sha256     : ${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 24)}`)
console.log(`whitespace : ${/\s/.test(key)}`)
console.log(`alphabet   : ${/[+/]/.test(key) ? 'standard base64' : 'url-safe base64'}`)
console.log(`decoded    : ${JSON.stringify(info)}`)
console.log('')

const probe = async (label, url, init = {}) => {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { 'x-api-key': key, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(25_000),
    })
    const body = (await response.text()).slice(0, 130).replace(/\s+/g, ' ')
    console.log(`${String(response.status).padEnd(5)} ${label.padEnd(44)} ${body}`)
    return response.status
  } catch (error) {
    console.log(`ERR   ${label.padEnd(44)} ${error?.cause?.code ?? error?.message}`)
    return 0
  }
}

console.log('--- live probes (read-only, creates nothing) ------------------')
const readStatus = await probe('GET /assets/v1/assets/1', 'https://apis.roblox.com/assets/v1/assets/1')

console.log('')
console.log('--- verdict --------------------------------------------------')
if (readStatus === 401) {
  console.log('401 INVALID  - Roblox does not recognise this key. Not a permission problem:')
  console.log('               the value is wrong, deleted, or not yet propagated. Re-copy or regenerate it.')
} else if (readStatus === 403) {
  console.log('403 DENIED   - the key is valid but has no "assets" permission.')
  console.log('               Dashboard -> API Keys -> this key -> Access Permissions ->')
  console.log('               Select API System: assets, then Select Operations: Read + Write.')
} else if (readStatus === 404 || readStatus === 200) {
  console.log(`${readStatus} AUTHORIZED - the key authenticates and holds "assets" permission. Uploads should work.`)
} else if (readStatus === 0) {
  console.log('NETWORK      - could not reach apis.roblox.com from this process (see the code above).')
} else {
  console.log(`${readStatus} UNEXPECTED - see the body above.`)
}
console.log('')
console.log(describeApiKeyBriefly(key))

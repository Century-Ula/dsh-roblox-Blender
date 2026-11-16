// Replace the openCloudKey value in the profile patch with the contents of a
// file, so a ~1 KB secret never has to survive shell quoting.
import { readFileSync, writeFileSync } from 'node:fs'

const CONFIG = 'C:/Users/admin/.dsh/profiles/desktop/cordis.patch.yml'
const keyFile = process.argv[2]
const key = readFileSync(keyFile, 'utf8').trim()

if (!/^[A-Za-z0-9+/=_-]{200,}$/.test(key)) {
  console.error(`refusing to write: value does not look like an API key (length ${key.length})`)
  process.exit(1)
}

const yml = readFileSync(CONFIG, 'utf8')
if (!/openCloudKey:\s*"[^"]*"/.test(yml)) {
  console.error('no openCloudKey line found')
  process.exit(1)
}
const updated = yml.replace(/openCloudKey:\s*"[^"]*"/, `openCloudKey: "${key}"`)
writeFileSync(CONFIG, updated, 'utf8')
console.log(`openCloudKey replaced (length ${key.length})`)

// StudioCore logger - append-only log file with rotation and secret redaction.
// Kept dependency-free on purpose: StudioCore must load on a bare Node install.

import fs from 'node:fs'
import path from 'node:path'

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }
const MAX_BYTES = 2 * 1024 * 1024

// Redact anything that looks like a credential before it reaches a log file.
// Only patterns we know about are touched; unknown text is kept verbatim so
// diagnostics stay useful.
export function redact(value) {
  if (value === undefined || value === null) return value
  let text = typeof value === 'string' ? value : String(value)
  text = text.replace(
    /(openCloudKey\s*["']?\s*[:=]\s*["']?)([A-Za-z0-9_\-.:+/]{6,})/gi,
    '$1***',
  )
  text = text.replace(
    /(ROBLOX_OPEN_CLOUD_KEY\s*[:=]\s*)([A-Za-z0-9_\-.:+/]{6,})/gi,
    '$1***',
  )
  return text
}

export function createLogger({ file = '', level = 'info', echo = () => {} } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info
  const recent = []
  const MAX_RECENT = 200
  let stream = null

  function ensureStream() {
    if (stream || !file) return stream
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      stream = fs.createWriteStream(file, { flags: 'a' })
    } catch {
      stream = null
    }
    return stream
  }

  function rotate() {
    if (!file) return
    try {
      const stat = fs.statSync(file)
      if (stat.size <= MAX_BYTES) return
      stream?.end()
      stream = null
      fs.renameSync(file, `${file}.1`)
    } catch {
      // missing file / rename race - not fatal
    }
  }

  function write(levelName, message, extra) {
    if ((LEVELS[levelName] ?? LEVELS.info) < threshold) return
    const detail = extra === undefined ? '' : ` ${safeJson(extra)}`
    const line = `${new Date().toISOString()} ${levelName.toUpperCase()} ${redact(message)}${detail}`
    recent.push(line)
    if (recent.length > MAX_RECENT) recent.shift()
    try {
      echo(line)
    } catch {
      // a broken echo sink must never break the engine
    }
    rotate()
    ensureStream()?.write(`${line}\n`)
  }

  return {
    file,
    debug: (message, extra) => write('debug', message, extra),
    info: (message, extra) => write('info', message, extra),
    warn: (message, extra) => write('warn', message, extra),
    error: (message, extra) => write('error', message, extra),
    tail: (count = 50) => recent.slice(-count),
    close() {
      try {
        stream?.end()
      } catch {
        // ignore
      }
      stream = null
    },
  }
}

function safeJson(value) {
  try {
    return redact(JSON.stringify(value))
  } catch {
    return redact(String(value))
  }
}

// StudioCore stdio transport - newline-delimited JSON-RPC over a child process.
//
// This is intentionally small and dependency-free. The framing is one JSON
// object per line (the common MCP stdio convention); responses are matched by
// id, never by arrival order. A single reader owns the stream, stderr is
// drained into a ring buffer so the child can never block on a full pipe.

import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'

export class TransportError extends Error {
  constructor(message, { code = 'TRANSPORT', cause } = {}) {
    super(message)
    this.name = 'TransportError'
    this.code = code
    if (cause) this.cause = cause
  }
}

const MAX_LINE_BYTES = 32 * 1024 * 1024
const MAX_STDERR_LINES = 200

function noop() {}

export class StdioTransport extends EventEmitter {
  constructor({
    command,
    args = [],
    cwd,
    env,
    logger = { debug: noop, info: noop, warn: noop, error: noop },
    spawnImpl = spawn,
    maxLineBytes = MAX_LINE_BYTES,
  }) {
    super()
    this.command = command
    this.args = args
    this.cwd = cwd
    this.env = env
    this.logger = logger
    this.spawnImpl = spawnImpl
    this.maxLineBytes = maxLineBytes
    this.proc = null
    this.exit = null
    this.pending = new Map()
    this.nextId = 0
    this.buffer = ''
    this.stderrLines = []
    this.stderrBytes = 0
    this.stopping = false
  }

  get alive() {
    return Boolean(this.proc) && this.exit === null
  }

  get pid() {
    return this.proc?.pid ?? null
  }

  get stderrTail() {
    return this.stderrLines.slice(-25).join('\n')
  }

  start() {
    if (this.proc) throw new TransportError('transport already started', { code: 'ALREADY_STARTED' })
    const proc = this.spawnImpl(this.command, this.args, {
      cwd: this.cwd,
      env: { ...process.env, ...(this.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // A dedicated process group lets POSIX kill the whole tree; on Windows
      // the lifecycle layer uses taskkill /T instead.
      detached: process.platform !== 'win32',
    })
    this.proc = proc
    this.exit = null

    proc.on('error', (error) => {
      this.logger.warn(`transport spawn error: ${error.message}`)
      this.#failAll(new TransportError(`failed to start ${this.command}: ${error.message}`, { code: 'SPAWN', cause: error }))
    })
    proc.on('exit', (code, signal) => this.#onExit(code, signal))
    proc.stdout?.on('data', (chunk) => this.#onData(chunk))
    proc.stdout?.on('error', noop)
    proc.stderr?.on('data', (chunk) => this.#onStderr(chunk))
    proc.stderr?.on('error', noop)
    proc.stdin?.on('error', (error) => {
      this.logger.debug(`stdin error: ${error.message}`)
    })

    this.logger.debug(`spawned ${this.command} (pid ${proc.pid})`)
    return this
  }

  #onExit(code, signal) {
    this.exit = { code, signal, at: Date.now() }
    const how = `code ${code}${signal ? `, signal ${signal}` : ''}`
    this.logger.warn(`MCP process exited (${how})`)
    this.#failAll(
      new TransportError(`MCP process exited (${how})`, { code: 'PROCESS_EXIT' }),
    )
    this.emit('exit', this.exit)
  }

  #onStderr(chunk) {
    const text = chunk.toString('utf8')
    this.stderrBytes += Buffer.byteLength(text)
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue
      this.stderrLines.push(line)
      if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift()
    }
    this.logger.debug(`mcp stderr: ${text.trim()}`)
  }

  #onData(chunk) {
    this.buffer += chunk.toString('utf8')
    if (this.buffer.length > this.maxLineBytes && !this.buffer.includes('\n')) {
      // A single unterminated frame bigger than the cap: drop it and report.
      const dropped = this.buffer.length
      this.buffer = ''
      this.logger.warn(`dropped oversized MCP frame (${dropped} bytes, no newline)`)
      return
    }
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      if (!line.trim()) continue
      this.#onLine(line)
    }
  }

  #onLine(line) {
    let payload
    try {
      payload = JSON.parse(line)
    } catch {
      this.logger.debug(`non-JSON line from MCP process: ${line.slice(0, 200)}`)
      return
    }
    if (payload?.id !== undefined && payload?.id !== null && (payload.result !== undefined || payload.error !== undefined)) {
      const entry = this.pending.get(payload.id)
      if (!entry) {
        this.logger.debug(`response for unknown id ${String(payload.id)}`)
        return
      }
      this.pending.delete(payload.id)
      clearTimeout(entry.timer)
      if (payload.error) {
        entry.reject(
          new TransportError(payload.error.message || 'MCP error', {
            code: 'RPC_ERROR',
            cause: payload.error,
          }),
        )
        if (entry.details) entry.details.error = payload.error
      } else {
        entry.resolve(payload.result)
      }
      return
    }
    if (payload?.method) {
      this.emit('notification', payload)
      if (payload.id !== undefined && payload.id !== null) {
        // Server-initiated request: acknowledge with an empty result so a
        // well-behaved server does not wait forever.
        this.#write({ jsonrpc: '2.0', id: payload.id, result: {} })
      }
    }
  }

  #failAll(error) {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(error)
    }
  }

  #write(payload) {
    if (!this.alive) throw new TransportError('MCP process is not running', { code: 'NOT_RUNNING' })
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch (error) {
      throw new TransportError(`failed writing to MCP stdin: ${error.message}`, {
        code: 'WRITE',
        cause: error,
      })
    }
  }

  request(method, params, { timeoutMs = 30_000, signal } = {}) {
    if (!this.alive) {
      return Promise.reject(new TransportError('MCP process is not running', { code: 'NOT_RUNNING' }))
    }
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new TransportError(`No response from ${method} after ${timeoutMs}ms`, {
            code: 'TIMEOUT',
          }),
        )
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer, method })
      if (signal) {
        if (signal.aborted) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(new TransportError('request aborted', { code: 'ABORTED' }))
          return
        }
        const onAbort = () => {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(new TransportError('request aborted', { code: 'ABORTED' }))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        this.#write({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  notify(method, params) {
    this.#write({ jsonrpc: '2.0', method, params })
  }

  async stop({ timeoutMs = 3_000 } = {}) {
    if (!this.proc || this.exit) return
    this.stopping = true
    const proc = this.proc
    try {
      proc.stdin.end()
    } catch {
      // ignore
    }
    const waited = await new Promise((resolve) => {
      if (this.exit) return resolve(true)
      const timer = setTimeout(() => resolve(false), timeoutMs)
      timer.unref?.()
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    if (!waited) await this.killTree()
  }

  async killTree() {
    const proc = this.proc
    if (!proc || this.exit) return
    if (process.platform === 'win32' && proc.pid) {
      // taskkill /T is required: the launcher wrapper would otherwise leave an
      // orphan StudioMCP.exe holding Studio's MCP port.
      await new Promise((resolve) => {
        try {
          const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          })
          killer.on('exit', () => resolve())
          killer.on('error', () => resolve())
        } catch {
          resolve()
        }
      })
      // Give Windows a moment to tear the tree down.
      await new Promise((resolve) => setTimeout(resolve, 150))
      return
    }
    try {
      if (proc.pid && proc.spawnargs && !proc.killed) process.kill(-proc.pid, 'SIGKILL')
      else proc.kill('SIGKILL')
    } catch {
      try {
        proc.kill('SIGKILL')
      } catch {
        // already gone
      }
    }
  }
}

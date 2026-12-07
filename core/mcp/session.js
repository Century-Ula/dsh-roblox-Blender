// StudioCore MCP session - protocol handshake, tool discovery, resilient calls.
//
// State machine (see docs/ARCHITECTURE.md):
//   idle -> launching -> handshaking -> waiting-for-studio -> ready
//            ^                                     |
//            +---- restarting <- degraded <- exit/heartbeat failure
//
// "ready" means tools/list returned tools. "Connected to Studio" is a stricter
// question answered by core/studio.js (a real read call must succeed).

import { EventEmitter } from 'node:events'
import { StdioTransport, TransportError } from './stdio.js'
import { normalizeToolList } from './catalog.js'

export const PROTOCOL_VERSIONS = ['2024-11-05', '2025-06-18', '2025-03-26']
export const CLIENT_INFO = { name: 'studio-core', version: '2.0.0' }

export const STATES = Object.freeze({
  IDLE: 'idle',
  LAUNCHING: 'launching',
  HANDSHAKING: 'handshaking',
  WAITING: 'waiting-for-studio',
  READY: 'ready',
  DEGRADED: 'degraded',
  RESTARTING: 'restarting',
  CLOSED: 'closed',
})

// Signatures that mean "Studio's MCP proxy dropped; a retry may work".
const TRANSIENT_RE =
  /disconnect|not connected|connection (?:lost|closed|reset)|econnreset|epipe|socket hang up|proxy.{0,24}(?:lost|stale|closed|restart)|transport closed|mcp process exited|no response from server|timed out/i

const TOOLS_RETRY_DELAYS = [300, 600, 1000, 1500, 2000, 3000]
const TOOLS_LIST_TIMEOUT_MS = 8_000
const TOOLS_WAIT_MS = 25_000

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function isTransient(error) {
  if (!error) return false
  if (error.code === 'TRANSIENT') return true
  if (error.code === 'PROCESS_EXIT' || error.code === 'NOT_RUNNING') return true
  return TRANSIENT_RE.test(String(error.message || ''))
}

function describe(error) {
  if (!error) return 'unknown error'
  const code = error.code ? `${error.code}: ` : ''
  return `${code}${error.message || String(error)}`
}

export class McpSession extends EventEmitter {
  constructor({
    launch,
    logger,
    protocolVersions = PROTOCOL_VERSIONS,
    toolsWaitMs = TOOLS_WAIT_MS,
    toolsRetryDelays = TOOLS_RETRY_DELAYS,
    requestTimeoutMs = 30_000,
    toolCallTimeoutMs = 120_000,
    maxRestarts = 5,
    restartBaseMs = 400,
    restartCapMs = 15_000,
    restartCooldownMs = 60_000,
  }) {
    super()
    if (typeof launch !== 'function') throw new TypeError('McpSession needs a launch() function')
    this.launch = launch
    this.logger = logger || { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
    this.protocolVersions = protocolVersions
    this.toolsWaitMs = toolsWaitMs
    this.toolsRetryDelays = toolsRetryDelays
    this.requestTimeoutMs = requestTimeoutMs
    this.toolCallTimeoutMs = toolCallTimeoutMs
    this.maxRestarts = maxRestarts
    this.restartBaseMs = restartBaseMs
    this.restartCapMs = restartCapMs
    this.restartCooldownMs = restartCooldownMs

    this.state = STATES.IDLE
    this.transport = null
    this.negotiatedVersion = null
    this.serverInfo = null
    this.tools = []
    this.restarts = 0
    this.lastError = null
    this.startedAt = null
    this.connectedAt = null
    this.toolsFetchCount = 0
    this.#restartPromise = null
    this.#stopping = false
  }

  #restartPromise

  #stopping

  get connected() {
    return this.state === STATES.READY
  }

  get pid() {
    return this.transport?.pid ?? null
  }

  get toolNames() {
    return this.tools.map((tool) => tool.name)
  }

  #setState(state, detail) {
    if (this.state === state) return
    const previous = this.state
    this.state = state
    this.logger.debug(`session state ${previous} -> ${state}${detail ? ` (${detail})` : ''}`)
    this.emit('state', { state, previous, detail })
  }

  async start({ waitForTools = true } = {}) {
    if (this.state === STATES.CLOSED) throw new Error('session is closed')
    if (this.transport?.alive) return this.status()
    this.#stopping = false
    this.startedAt ??= Date.now()
    this.#setState(STATES.LAUNCHING)
    await this.#spawn()
    this.#setState(STATES.HANDSHAKING)
    await this.#handshake()
    if (!waitForTools) {
      this.#setState(STATES.WAITING)
      return this.status()
    }
    await this.waitForTools()
    return this.status()
  }

  async #spawn() {
    const target = await this.launch({ reason: 'spawn' })
    if (!target || !target.command) {
      throw new TransportError('launch() did not return a command', { code: 'NO_TARGET' })
    }
    const transport = new StdioTransport({
      command: target.command,
      args: target.args || [],
      cwd: target.cwd,
      env: target.env,
      logger: this.logger,
    })
    transport.on('exit', (info) => {
      this.logger.warn(`session transport exited (code ${info.code})`)
      if (!this.#stopping && this.state !== STATES.RESTARTING) {
        this.lastError = `MCP process exited (code ${info.code})`
        this.#setState(STATES.DEGRADED, 'process exit')
      }
      this.emit('exit', info)
    })
    transport.on('notification', (payload) => this.emit('notification', payload))
    transport.start()
    this.transport = transport
    this.tools = []
    this.negotiatedVersion = null
    this.serverInfo = null
  }

  async #handshake() {
    let lastError = null
    for (const version of this.protocolVersions) {
      try {
        const result = await this.transport.request(
          'initialize',
          {
            protocolVersion: version,
            capabilities: {},
            clientInfo: { name: CLIENT_INFO.name, version: CLIENT_INFO.version },
          },
          { timeoutMs: this.requestTimeoutMs },
        )
        this.negotiatedVersion = result?.protocolVersion || version
        this.serverInfo = result?.serverInfo || null
        this.logger.info(`handshake ok (protocol ${this.negotiatedVersion})`)
        break
      } catch (error) {
        lastError = error
        const message = String(error?.message || '')
        const retryableVersion = error?.code === 'RPC_ERROR' && /protocol|version/i.test(message)
        if (!retryableVersion) throw error
        this.logger.warn(`server rejected protocol ${version}; trying next (${message})`)
      }
    }
    if (!this.negotiatedVersion) {
      throw new TransportError(`initialize failed for all protocol versions: ${describe(lastError)}`, {
        code: 'HANDSHAKE',
        cause: lastError,
      })
    }
    await this.transport.notify('notifications/initialized')
  }

  // Poll tools/list until the server advertises tools (StudioMCP starts empty
  // until it has bound to a running Studio instance).
  async waitForTools({ timeoutMs = this.toolsWaitMs } = {}) {
    const deadline = Date.now() + timeoutMs
    let attempt = 0
    while (true) {
      if (!this.transport?.alive) {
        this.#setState(STATES.DEGRADED, 'transport died while waiting for tools')
        return this.tools
      }
      try {
        const result = await this.transport.request('tools/list', {}, { timeoutMs: TOOLS_LIST_TIMEOUT_MS })
        this.toolsFetchCount += 1
        const tools = normalizeToolList(result?.tools)
        if (tools.length) {
          this.tools = tools
          this.connectedAt = Date.now()
          this.lastError = null
          this.#setState(STATES.READY, `${tools.length} tools`)
          this.emit('tools', { tools, source: 'waitForTools' })
          return tools
        }
      } catch (error) {
        if (!this.transport?.alive) {
          this.#setState(STATES.DEGRADED, describe(error))
          return this.tools
        }
        this.logger.debug(`tools/list attempt ${attempt + 1} failed: ${describe(error)}`)
      }
      if (Date.now() >= deadline) {
        this.#setState(STATES.WAITING, 'no tools yet - is Studio open with MCP enabled?')
        this.emit('waiting', { reason: 'no-tools' })
        return this.tools
      }
      const wait = this.toolsRetryDelays[Math.min(attempt, this.toolsRetryDelays.length - 1)]
      attempt += 1
      await delay(wait)
    }
  }

  normalizeResult(result) {
    const content = Array.isArray(result?.content) ? result.content : []
    const texts = []
    const images = []
    for (const item of content) {
      if (!item || typeof item !== 'object') continue
      if (item.type === 'text' && typeof item.text === 'string') texts.push(item.text)
      else if (item.type === 'image' && typeof item.data === 'string') {
        images.push({ data: item.data, mimeType: item.mimeType || 'image/png' })
      }
    }
    return {
      text: texts.join('\n'),
      images,
      isError: Boolean(result?.isError),
      raw: result,
      truncated: false,
    }
  }

  async #callOnce(name, args, { timeoutMs, signal } = {}) {
    const result = await this.transport.request(
      'tools/call',
      { name, arguments: args || {} },
      { timeoutMs: timeoutMs ?? this.toolCallTimeoutMs, signal },
    )
    return this.normalizeResult(result)
  }

  async callTool(name, args = {}, { timeoutMs, retryTransient = true, signal } = {}) {
    if (!this.transport?.alive) {
      if (this.#stopping) throw new TransportError('session is stopping', { code: 'STOPPING' })
      await this.restart('transport not alive before call')
    }
    try {
      return await this.#callOnce(name, args, { timeoutMs, signal })
    } catch (error) {
      if (!retryTransient || !isTransient(error)) throw error
      this.logger.warn(`transient call failure for ${name} (${describe(error)}); retrying once`)
      await delay(1_200)
      if (!this.transport?.alive) {
        await this.restart(`after transient failure on ${name}`)
      }
      this.emit('retry', { name, error: describe(error) })
      return this.#callOnce(name, args, { timeoutMs, signal })
    }
  }

  async restart(reason = 'manual', { maxAttempts = this.maxRestarts } = {}) {
    if (this.#restartPromise) return this.#restartPromise
    this.#restartPromise = this.#doRestart(reason, maxAttempts).finally(() => {
      this.#restartPromise = null
    })
    return this.#restartPromise
  }

  async #doRestart(reason, maxAttempts) {
    if (this.#stopping) throw new TransportError('session is stopping', { code: 'STOPPING' })
    this.logger.warn(`restarting session: ${reason}`)
    let lastError = null
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      this.#setState(STATES.RESTARTING, `${reason} (attempt ${attempt}/${maxAttempts})`)
      try {
        await this.#teardownTransport()
        await this.#spawn()
        this.#setState(STATES.HANDSHAKING)
        await this.#handshake()
        await this.waitForTools({ timeoutMs: Math.min(this.toolsWaitMs, 10_000) })
        this.restarts += 1
        this.emit('restarted', { attempt, reason })
        return this.status()
      } catch (error) {
        lastError = error
        this.lastError = describe(error)
        this.logger.error(`restart attempt ${attempt} failed: ${describe(error)}`)
        const backoff = Math.min(this.restartBaseMs * 2 ** (attempt - 1), this.restartCapMs)
        if (attempt < maxAttempts) await delay(backoff)
      }
    }
    this.#setState(STATES.DEGRADED, `restart failed: ${this.lastError}`)
    throw new TransportError(`could not restart MCP session: ${this.lastError}`, {
      code: 'RESTART_FAILED',
      cause: lastError,
    })
  }

  async #teardownTransport() {
    const transport = this.transport
    this.transport = null
    if (!transport) return
    try {
      await transport.stop({ timeoutMs: 1_500 })
    } catch {
      await transport.killTree().catch(() => {})
    }
  }

  async close() {
    this.#stopping = true
    this.#setState(STATES.CLOSED)
    await this.#teardownTransport()
    this.tools = []
    this.emit('closed')
  }

  status() {
    return {
      state: this.state,
      pid: this.pid,
      protocolVersion: this.negotiatedVersion,
      serverInfo: this.serverInfo,
      tools: this.tools.length,
      restarts: this.restarts,
      lastError: this.lastError,
      startedAt: this.startedAt,
      connectedAt: this.connectedAt,
      stderrTail: this.transport?.stderrTail || '',
    }
  }
}

// SPDX-License-Identifier: MIT
/**
 * Roblox engine facade for the DSH plugin.
 *
 * v2.0.0 replaces the ZeroScript-Free WebSocket bridge (bridge.py, GPL-3.0)
 * with StudioCore: an original Node engine that speaks MCP stdio directly to
 * Roblox's own StudioMCP.exe. This class keeps the public shape the rest of
 * the plugin already uses (start/stop/restart/refreshStatus/listTools/
 * callTool/subscribe + status/tools/isOpen) so tools.js, detect.js, routes.js
 * and index.js do not need to know how the engine is implemented.
 */

import { createStudioCore } from '../core/core.js'

/** Legacy constant kept for API compatibility; StudioCore has no port. */
export const DEFAULT_PORT = 17613

const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000

/** A structured failure the caller can render without throwing a raw Error. */
export class BridgeError extends Error {
  constructor(message, kind = 'bridge_error') {
    super(message)
    this.name = 'BridgeError'
    this.kind = kind
  }
}

export class RobloxBridge {
  #engine
  #log
  #logError
  #listeners = new Set()

  #state = 'idle' // idle | starting | open | offline | closed
  #stopped = false
  #runToken = 0
  #retryTimer = null
  #retryDelay = RETRY_MIN_MS
  #pollTimer = null
  #tools = []
  #status = {
    connected: false,
    port: 0,
    mcpAlive: false,
    studio: false,
    studioApp: false,
    studioProc: false,
    servers: [],
    updatedAt: 0,
  }

  /** True while the engine is booting or the engine is launching StudioMCP. */
  launching = false

  /**
   * @param {object} [options]
   * @param {number} [options.port] legacy, ignored (kept for config compat)
   * @param {string} [options.host] legacy, ignored
   * @param {(msg: string) => void} [options.log]
   * @param {(msg: string) => void} [options.logError]
   * @param {number} [options.statusPollMs]
   * @param {object} [options.config] plugin config
   * @param {string} [options.logDir]
   * @param {import('../core/core.js').StudioCore} [options.engine] test hook
   */
  constructor(options = {}) {
    this.#log = options.log || (() => {})
    this.#logError = options.logError || options.log || (() => {})
    this.statusPollMs = options.statusPollMs ?? 10_000
    this.config = options.config || {}
    this.legacyPort = Number(options.port) || DEFAULT_PORT
    this.#engine =
      options.engine ||
      createStudioCore({
        name: 'studio-core',
        logDir: options.logDir,
        logger: options.logger,
        launch: options.launch,
        config: this.config,
      })
    this.#bindEngine()
  }

  // ------------------------------------------------------------------ getters

  get engine() {
    return this.#engine
  }

  /** Legacy; kept so old log lines and status payloads still render. */
  get port() {
    return this.legacyPort
  }

  set port(value) {
    this.legacyPort = Number(value) || this.legacyPort
  }

  get url() {
    return 'stdio://StudioMCP'
  }

  get state() {
    return this.#state
  }

  /** True while StudioMCP is up and speaking MCP (tools may still be empty). */
  get isOpen() {
    if (this.#state !== 'open') return false
    const state = this.#engine.status().state
    return state === 'ready' || state === 'waiting-for-studio'
  }

  /** Snapshot of the most recent status. */
  get status() {
    const core = this.#engine.status()
    return {
      ...this.#status,
      connected: this.isOpen,
      mcpAlive: core.state === 'ready' || core.state === 'waiting-for-studio',
      studio: Boolean(this.#status.studio),
      servers: [{ id: 'roblox', alive: core.state === 'ready', tools: this.#tools.length }],
      updatedAt: this.#status.updatedAt,
      core,
    }
  }

  /** Cached MCP tool catalog in the shape the rest of the plugin expects. */
  get tools() {
    return this.#tools
  }

  /** Subscribe to events: status | tools | call-start | call-end | log. */
  subscribe(listener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #emit(event) {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event)
      } catch (error) {
        this.#logError(`listener failed: ${error?.message ?? error}`)
      }
    }
  }

  #emitStatus() {
    this.#status.updatedAt = Date.now()
    this.#emit({ type: 'status', status: this.status })
  }

  #absorbTools(tools) {
    const next = (Array.isArray(tools) ? tools : []).map((tool) => ({ ...tool, server: 'roblox' }))
    const same =
      next.length === this.#tools.length && next.every((tool, index) => tool.name === this.#tools[index]?.name)
    this.#tools = next
    if (!same) {
      this.#log(`engine reports ${next.length} tool(s): ${next.slice(0, 8).map((tool) => tool.name).join(', ')}${next.length > 8 ? ', ...' : ''}`)
      this.#emit({ type: 'tools', tools: next, status: this.status, servers: this.status.servers })
    }
  }

  #bindEngine() {
    this.#engine.on('state', (event) => {
      this.#emit({ type: 'log', level: 'info', message: `engine ${event.previous} -> ${event.state}${event.detail ? ` (${event.detail})` : ''}` })
      this.#emitStatus()
    })
    this.#engine.on('tools', (event) => {
      this.#absorbTools(event.tools)
      this.#emitStatus()
    })
    this.#engine.on('retry', (event) => {
      this.#emit({ type: 'log', level: 'warn', message: `retrying ${event.name} after a transient failure` })
    })
    this.#engine.on('waiting', () => {
      this.#emit({ type: 'log', level: 'warn', message: 'StudioMCP is up but no Studio is connected - open a place in Studio and enable its MCP server' })
      this.#emitStatus()
    })
  }

  // --------------------------------------------------------------- lifecycle

  /** Start the engine. Resolves immediately; boot happens in the background. */
  start() {
    this.#stopped = false
    if (this.#state === 'open' || this.#state === 'starting') return this
    this.#state = 'starting'
    this.launching = true
    const token = ++this.#runToken
    void this.#boot(token)
    return this
  }

  async #boot(token) {
    this.#emitStatus()
    try {
      await this.#engine.start()
      if (token !== this.#runToken || this.#stopped) return
      this.#state = 'open'
      this.#retryDelay = RETRY_MIN_MS
      this.launching = false
      this.#absorbTools(this.#engine.tools)
      this.#log(`engine ready (${this.#tools.length} tools)`)
      this.#emitStatus()
      this.#startPolling()
      void this.refreshStatus().catch(() => {})
    } catch (error) {
      if (token !== this.#runToken || this.#stopped) return
      this.#state = 'offline'
      this.launching = false
      this.#logError(`engine start failed: ${error?.message ?? error}`)
      this.#emit({ type: 'log', level: 'error', message: `engine start failed: ${error?.message ?? error}` })
      this.#emitStatus()
      this.#scheduleRetry(token)
    }
  }

  #scheduleRetry(token) {
    if (this.#stopped || this.#retryTimer) return
    const delay = this.#retryDelay
    this.#retryDelay = Math.min(this.#retryDelay * 2, RETRY_MAX_MS)
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null
      void this.#retryBoot(token)
    }, delay)
    this.#retryTimer?.unref?.()
  }

  async #retryBoot(token) {
    if (token !== this.#runToken || this.#stopped) return
    try {
      await this.#engine.start()
      if (token !== this.#runToken || this.#stopped) return
      this.#state = 'open'
      this.#retryDelay = RETRY_MIN_MS
      this.#absorbTools(this.#engine.tools)
      this.#startPolling()
      this.#emitStatus()
      this.#log('engine recovered on retry')
    } catch (error) {
      this.#logError(`engine retry failed: ${error?.message ?? error}`)
      this.#emitStatus()
      this.#scheduleRetry(token)
    }
  }

  #clearTimers() {
    if (this.#retryTimer) clearTimeout(this.#retryTimer)
    if (this.#pollTimer) clearInterval(this.#pollTimer)
    this.#retryTimer = null
    this.#pollTimer = null
  }

  #startPolling() {
    if (this.#pollTimer || !this.statusPollMs) return
    this.#pollTimer = setInterval(() => {
      void this.refreshStatus().catch(() => {})
    }, this.statusPollMs)
    this.#pollTimer?.unref?.()
  }

  stop() {
    this.#stopped = true
    this.#runToken += 1
    this.#clearTimers()
    this.#state = 'closed'
    this.launching = false
    this.#tools = []
    this.#emitStatus()
    return this.#engine.stop().catch((error) => {
      this.#logError(`engine stop failed: ${error?.message ?? error}`)
    })
  }

  /** Restart the engine (manual retry / recovery). */
  restart() {
    if (this.#state === 'closed') {
      return this.start()
    }
    const token = ++this.#runToken
    this.#clearTimers()
    this.#state = 'starting'
    this.launching = true
    this.#emitStatus()
    void (async () => {
      try {
        await this.#engine.restart('bridge.restart()')
        if (token !== this.#runToken || this.#stopped) return
        this.#state = 'open'
        this.#retryDelay = RETRY_MIN_MS
        this.launching = false
        this.#absorbTools(this.#engine.tools)
        this.#emitStatus()
        this.#startPolling()
      } catch (error) {
        if (token !== this.#runToken || this.#stopped) return
        this.#state = 'offline'
        this.launching = false
        this.#logError(`engine restart failed: ${error?.message ?? error}`)
        this.#emitStatus()
        this.#scheduleRetry(token)
      }
    })()
    return this
  }

  /** Ask the engine for a fresh status snapshot (cheap: lists studios). */
  async refreshStatus() {
    const core = this.#engine.status()
    let studios = []
    try {
      studios = await this.#engine.listStudios({ timeoutMs: 8_000 })
    } catch {
      studios = []
    }
    this.#status.studio = studios.length > 0
    this.#status.studioApp = Boolean(core.discovery?.ok || core.ready)
    this.#status.studioProc = core.pid !== null && core.pid !== undefined
    this.#status.port = 0
    if (Array.isArray(core.tools?.names)) this.#absorbTools(this.#engine.tools)
    // If the MCP child died and the session could not revive it, restart the
    // engine. The periodic refresh keeps this self-healing path alive.
    if (!this.#stopped && this.#state === 'open' && core.state === 'closed') {
      this.#log('engine exited; restarting')
      this.restart()
    }
    this.#emitStatus()
    return this.status
  }

  /** Return the engine tool catalog (kept for the old call sites). */
  async listTools(refresh = false) {
    if (!this.isOpen) {
      if (this.#state === 'idle' || this.#state === 'offline') this.start()
      throw new BridgeError('Roblox engine is not ready', 'disconnected')
    }
    const tools = this.#engine.tools
    this.#absorbTools(tools)
    if (refresh) this.#emitStatus()
    return this.#tools
  }

  /**
   * Execute one Studio MCP tool.
   * @returns {Promise<{ok: boolean, text: string, images: Array<{data: string, mimeType?: string}>, error?: string, kind?: string}>}
   */
  async callTool(name, args = {}, timeoutMs = this.config.toolCallTimeoutMs || 120_000) {
    if (!name) throw new BridgeError('tool name is required', 'bad_request')
    if (!this.isOpen) throw new BridgeError('Roblox engine is not ready', 'disconnected')
    this.#emit({ type: 'call-start', name, arguments: args, at: Date.now() })
    const started = Date.now()
    try {
      const result = await this.#engine.callTool(name, args, { timeoutMs: timeoutMs + 15_000 })
      const ok = !result.isError
      const mapped = {
        ok,
        text: result.text || '',
        images: result.images || [],
        error: ok ? undefined : result.text || 'tool reported an error',
        kind: ok ? undefined : 'tool_error',
      }
      this.#emit({ type: 'call-end', name, ok, ms: Date.now() - started, result: mapped })
      return mapped
    } catch (error) {
      this.#emit({ type: 'call-end', name, ok: false, ms: Date.now() - started, result: { ok: false, error: error?.message } })
      throw error
    }
  }

  /** Restart the MCP engine (the old API restarted one named server). */
  async restartServer(serverId = 'roblox') {
    this.#log(`restarting engine (requested server: ${serverId})`)
    this.restart()
    return { ok: true, server: serverId, tools: this.#tools }
  }
}

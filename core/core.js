// StudioCore - the original engine behind dsh-roblox-Blender.
//
// Replaces the GPL-3.0 ZeroScript-Free Python bridge with a Node process that
// talks the MCP stdio protocol to Roblox's own StudioMCP.exe. The facade below
// is what lib/* imports; it owns discovery, the MCP session and Studio
// resolution. See docs/ARCHITECTURE.md.
//
// Original implementation (clean-room). No ZeroScript-Free code is used.

import { EventEmitter } from 'node:events'
import { createLogger, redact } from './log.js'
import { discover, clearDiscoveryCache, summarize } from './discovery.js'
import { McpSession, STATES } from './mcp/session.js'
import { toolSummary, hasTool, findTool, describeTools, sortTools } from './mcp/catalog.js'
import { detectStudio, listStudios, resolveStudioId, studioSummary, StudioError } from './studio.js'
import { resolveLicense } from './licensing.js'

export { STATES } from './mcp/session.js'
export { StudioError } from './studio.js'

export const VERSION = '2.0.0'

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Create the engine.
 *
 * @param {object} [options]
 * @param {string} [options.name] logical name used in logs
 * @param {string} [options.logDir] directory for core.log
 * @param {object} [options.config] plugin config (logger level etc.)
 * @param {(info: object) => Promise<object>} [options.launch] test hook: return
 *        `{command, args, env, cwd}` instead of discovering StudioMCP.exe
 */
export function createStudioCore(options = {}) {
  return new StudioCore(options)
}

export class StudioCore extends EventEmitter {
  constructor({ name = 'studio-core', logDir, logger, launch, config = {} } = {}) {
    super()
    this.name = name
    this.config = config
    const file = logDir ? `${logDir.replace(/[\\/]+$/, '')}/${name}.log` : ''
    this.logger =
      logger ||
      createLogger({ file, level: config.logLevel || 'info' })
    this.launchOverride = typeof launch === 'function' ? launch : null
    this.license = resolveLicense({ config })
    this.session = null
    this.discoveryResult = null
    this.lastStudioState = null
    this.startedAt = null
    this.stopping = false
  }

  /** Cheap status payload; never throws. */
  status() {
    const session = this.session
    const tools = session?.tools || []
    return {
      engine: VERSION,
      name: this.name,
      ok: Boolean(session && session.state === STATES.READY),
      state: session?.state || 'idle',
      ready: session?.state === STATES.READY,
      pid: session?.pid ?? null,
      protocol: session?.negotiatedVersion || null,
      server: session?.serverInfo || null,
      tools: toolSummary(tools),
      restarts: session?.restarts ?? 0,
      lastError: session?.lastError || null,
      studio: studioSummary(this.lastStudioState),
      discovery: this.discoveryResult ? summarize(this.discoveryResult) : null,
      license: { status: this.license.status, valid: this.license.valid, plan: this.license.payload?.plan || null },
      startedAt: this.startedAt,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
    }
  }

  /** Tools list, sorted by name. */
  get tools() {
    return sortTools(this.session?.tools || [])
  }

  hasTool(name) {
    return hasTool(this.session?.tools || [], name)
  }

  findTool(name) {
    return findTool(this.session?.tools || [], name)
  }

  describeTools(options) {
    return describeTools(this.tools, options)
  }

  async #resolveLaunch(info = {}) {
    if (this.launchOverride) {
      const target = await this.launchOverride(info)
      this.logger.debug(`launch override -> ${target?.command || '(none)'}`)
      return target
    }
    this.discoveryResult = await discover({
      env: process.env,
      platform: process.platform,
      force: info.force === true,
      explicit: this.config.studioMcpPath || this.config.mcpPath,
    })
    if (!this.discoveryResult.ok) {
      const detail = this.discoveryResult.error || 'Roblox Studio / StudioMCP.exe not found'
      this.logger.warn(`discovery failed: ${detail}`)
      throw new Error(detail)
    }
    return { command: this.discoveryResult.mcpExe, args: [] }
  }

  /** Start the engine. Resolves with status(); rejects on discovery/handshake failure. */
  async start({ waitForTools = true } = {}) {
    if (this.session) {
      const status = this.status()
      if (status.ok || this.session.state === STATES.WAITING) return status
      await this.stop()
    }
    this.stopping = false
    this.startedAt ??= Date.now()
    this.logger.info(`starting ${this.name} ${VERSION}`)
    const session = new McpSession({
      launch: (info) => this.#resolveLaunch(info),
      logger: this.logger,
      requestTimeoutMs: this.config.requestTimeoutMs || 30_000,
      toolCallTimeoutMs: this.config.toolCallTimeoutMs || 120_000,
    })
    this.session = session
    session.on('state', (event) => {
      this.logger.debug(`state ${event.previous} -> ${event.state}${event.detail ? ` (${event.detail})` : ''}`)
      this.emit('state', event)
    })
    session.on('tools', (event) => this.emit('tools', event))
    session.on('retry', (event) => this.emit('retry', event))
    session.on('waiting', (event) => this.emit('waiting', event))
    session.on('exit', (event) => this.emit('exit', event))
    try {
      await session.start({ waitForTools })
    } catch (error) {
      this.logger.error(`start failed: ${error.message || error}`)
      throw error
    }
    return this.status()
  }

  /** Call an MCP tool. Merges studio_id when the caller provides one. */
  async callTool(name, args = {}, { studioId, timeoutMs, retryTransient = true } = {}) {
    if (!this.session) throw new Error('engine is not started')
    const callArgs = isPlainObject(args) ? { ...args } : {}
    if (studioId && !callArgs.studio_id) callArgs.studio_id = studioId
    return this.session.callTool(name, callArgs, { timeoutMs, retryTransient })
  }

  /** List connected studios (never throws for "no studio"; returns empty list). */
  async listStudios(options) {
    if (!this.session) throw new Error('engine is not started')
    const listed = await listStudios(this.session, options)
    return listed.studios
  }

  /** Resolve + verify the studio a later call should use. */
  async detectStudio({ studioId, timeoutMs } = {}) {
    if (!this.session) throw new Error('engine is not started')
    const state = await detectStudio(this.session, { studioId, timeoutMs })
    this.lastStudioState = state
    return state
  }

  /** Pick a studio id for a call: explicit wins, one studio is automatic. */
  async resolveStudioId(explicit) {
    const studios = await this.listStudios()
    try {
      return resolveStudioId(studios, explicit)
    } catch (error) {
      if (error instanceof StudioError) this.emit('studio-error', error)
      throw error
    }
  }

  async restart(reason = 'manual') {
    if (!this.session) return this.start()
    this.logger.info(`restart requested: ${reason}`)
    await this.session.restart(reason)
    return this.status()
  }

  async healthCheck({ studioId } = {}) {
    try {
      const state = await this.detectStudio({ studioId })
      this.lastStudioState = state
      return state
    } catch (error) {
      return { ok: false, code: 'HEALTH_FAILED', reason: error.message || String(error) }
    }
  }

  async stop() {
    this.stopping = true
    const session = this.session
    this.session = null
    if (session) {
      try {
        await session.close()
      } catch (error) {
        this.logger.warn(`stop failed: ${error.message || error}`)
      }
    }
    this.emit('closed')
  }

  /** Redact engine status before logging/returning it over HTTP. */
  redactedStatus() {
    const status = this.status()
    return {
      ...status,
      lastError: status.lastError ? redact(String(status.lastError)) : null,
    }
  }
}

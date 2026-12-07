// SPDX-License-Identifier: MIT
/**
 * Studio detection for the StudioCore engine (v2).
 *
 * "Studio is running" and "Studio is usable" are different things, and the
 * difference matters every time someone asks why a tool failed:
 *
 *   1. the engine process is up and speaking MCP        (StudioCore status)
 *   2. StudioMCP advertised a tool catalog              (tools/list)
 *   3. a Studio instance is attached to it              (list_roblox_studios)
 *   4. a real tool call round-trips                     (get_studio_state)
 *
 * This module fuses those layers into ONE verdict with the corrective step for
 * the user, watches for transitions so the plugin can react the moment Studio
 * appears, and - once the ladder reaches the top - proves the whole chain by
 * actually running a read-only tool.
 *
 * Verification is deliberately a real call rather than another status read:
 * every layer below it can look healthy while the MCP child is wedged, and the
 * whole point of this feature is to answer "connected" only when it is true.
 */

/** Verdict ladder, worst to best. */
export const VERDICTS = Object.freeze({
  ENGINE_OFFLINE: 'engine-offline',
  ENGINE_STARTING: 'engine-starting',
  MCP_DOWN: 'mcp-down',
  STUDIO_CLOSED: 'studio-closed',
  PROBE_UNKNOWN: 'probe-unknown',
  CONNECTED: 'connected',
})

const PRESENTATION = {
  [VERDICTS.ENGINE_OFFLINE]: {
    level: 'error',
    label: '引擎离线',
    detail: 'StudioCore 没有运行：没有找到 Roblox Studio 自带的 StudioMCP，或启动失败。',
    action: '确认 Roblox Studio 已安装（StudioMCP.exe 随 Studio 一起安装）；插件会自动重试启动。',
  },
  [VERDICTS.ENGINE_STARTING]: {
    level: 'warn',
    label: '引擎启动中',
    detail: '正在启动 StudioMCP 并完成 MCP 握手。',
    action: null,
  },
  [VERDICTS.MCP_DOWN]: {
    level: 'error',
    label: 'Studio MCP 无响应',
    detail: 'StudioMCP 进程在运行，但还没有发布任何工具（通常表示它还没连上 Studio）。',
    action: '在 Studio 里加载一个 place，并确认 MCP 已启用；引擎会继续重试。',
  },
  [VERDICTS.STUDIO_CLOSED]: {
    level: 'idle',
    label: 'Studio 未连接',
    detail: '引擎正常，但没有检测到已接入的 Roblox Studio。',
    action: '打开 Roblox Studio 并加载一个 place；首次使用需在 Assistant Settings → MCP Servers 勾选 "Enable Studio as MCP server"。',
  },
  [VERDICTS.PROBE_UNKNOWN]: {
    level: 'warn',
    label: '状态未知',
    detail: '探测请求没有得到明确回答（可能是 Studio 正忙或刚启动）。',
    action: '稍等几秒，插件会自动重试。',
  },
  [VERDICTS.CONNECTED]: {
    level: 'ok',
    label: '已连接',
    detail: 'Roblox Studio 已就绪，工具可以正常调用。',
    action: null,
  },
}

/** Cheap, side-effect-free tool used to prove the chain really works. */
const VERIFY_TOOL = 'get_studio_state'
/** Lists the Studio instances attached to MCP; unlike the Studio tools it needs no studio_id. */
const STUDIO_LIST_TOOL = 'list_roblox_studios'

export class StudioDetector {
  #bridge
  #log
  #intervalMs
  #verify
  #timer = null
  #listeners = new Set()
  #busy = false

  #state = {
    verdict: VERDICTS.ENGINE_OFFLINE,
    label: PRESENTATION[VERDICTS.ENGINE_OFFLINE].label,
    detail: PRESENTATION[VERDICTS.ENGINE_OFFLINE].detail,
    action: PRESENTATION[VERDICTS.ENGINE_OFFLINE].action,
    level: PRESENTATION[VERDICTS.ENGINE_OFFLINE].level,
    verified: false,
    proof: null,
    tools: 0,
    studios: [],
    layers: { engine: false, mcp: false, attached: false, verified: false },
    at: 0,
    changedAt: 0,
    checks: 0,
  }

  /** @type {Array<{verdict: string, at: number}>} */
  #history = []

  /**
   * @param {object} options
   * @param {import('./bridge.js').RobloxBridge} options.bridge
   * @param {(msg: string) => void} [options.log]
   * @param {number} [options.intervalMs] how often to re-probe
   * @param {boolean} [options.verify] run a real tool call once the ladder tops out
   */
  constructor({ bridge, log = () => {}, intervalMs = 5_000, verify = true }) {
    this.#bridge = bridge
    this.#log = log
    this.#intervalMs = intervalMs
    this.#verify = verify
  }

  get state() {
    return { ...this.#state, history: this.#history.slice(-12) }
  }

  subscribe(listener) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #emit(event) {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event)
      } catch (error) {
        this.#log(`detector listener failed: ${error?.message ?? error}`)
      }
    }
  }

  start() {
    if (this.#timer) return this
    const tick = () => {
      void this.detect().catch(() => {})
    }
    this.#timer = setInterval(tick, this.#intervalMs)
    if (typeof this.#timer?.unref === 'function') this.#timer.unref()
    tick()
    return this
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
  }

  /**
   * Probe every layer once and update the verdict.
   * @param {object} [options]
   * @param {boolean} [options.force] ask the engine for a fresh snapshot (default true)
   * @param {boolean|null} [options.verify] run the proving tool call. Default:
   *   only when this probe is the one that reaches "connected" - verifying on
   *   every tick would mean a real Studio call every few seconds forever.
   * @returns {Promise<object>} the new state
   */
  async detect({ force = true, verify = null } = {}) {
    if (this.#busy) return this.state
    this.#busy = true
    try {
      const next = await this.#probe(force, verify)
      this.#apply(next)
      return this.state
    } finally {
      this.#busy = false
    }
  }

  async #probe(force, verifyOption) {
    const base = {
      verified: false,
      proof: null,
      tools: this.#bridge.tools.length,
      studios: [],
      layers: { engine: false, mcp: false, attached: false, verified: false },
    }

    if (!this.#bridge.isOpen) {
      const engineState = this.#bridge.engine.status().state
      const starting = engineState === 'starting' || engineState === 'launching' || engineState === 'handshaking'
      return {
        ...base,
        verdict: starting ? VERDICTS.ENGINE_STARTING : VERDICTS.ENGINE_OFFLINE,
        tools: 0,
      }
    }
    base.layers.engine = true

    let studios = []
    try {
      studios = await this.#bridge.engine.listStudios({ timeoutMs: 15_000 })
    } catch (error) {
      const code = error?.code
      if (code === 'NOT_READY') {
        return { ...base, verdict: VERDICTS.MCP_DOWN, detail: String(error.message || error) }
      }
      // The engine answered but the probe did not: report that honestly rather
      // than reusing a stale snapshot.
      return { ...base, verdict: VERDICTS.PROBE_UNKNOWN, detail: String(error?.message ?? error) }
    }
    base.studios = studios
    base.tools = this.#bridge.tools.length
    base.layers.mcp = base.tools > 0
    base.layers.attached = studios.length > 0

    if (base.tools === 0) return { ...base, verdict: VERDICTS.MCP_DOWN }
    if (!studios.length) return { ...base, verdict: VERDICTS.STUDIO_CLOSED }

    const wantVerify = verifyOption === null ? this.#state.verdict !== VERDICTS.CONNECTED : verifyOption !== false
    let verified = { verified: false, proof: null }
    if (wantVerify && this.#verify) {
      try {
        const studioId = studios[0]?.id
        const result = await this.#bridge.engine.detectStudio({ studioId, timeoutMs: 20_000 })
        verified = {
          verified: result?.ok === true && Boolean(result?.studio || result?.proof),
          proof:
            result?.proof ||
            (result?.ok ? `${studios[0]?.name || STUDIO_LIST_TOOL}: ${result?.mode || 'detected'}` : result?.reason || null),
        }
      } catch (error) {
        verified = { verified: false, proof: String(error?.message ?? error) }
      }
    }
    base.layers.verified = verified.verified || (!wantVerify && this.#state.verified === true)

    const name = studios[0]?.name || ''
    const suffix = studios.length > 1 ? `  (${studios.length} 个 Studio 已连接，调用工具时必须带 studio_id)` : ''
    return {
      ...base,
      verdict: VERDICTS.CONNECTED,
      verified: verified.verified || (!wantVerify && this.#state.verified === true),
      proof: verified.proof ?? (!wantVerify ? this.#state.proof : null),
      detail: name ? `已连接：${name}${suffix}` : PRESENTATION[VERDICTS.CONNECTED].detail,
    }
  }

  #apply(next) {
    const presentation = PRESENTATION[next.verdict] ?? PRESENTATION[VERDICTS.PROBE_UNKNOWN]
    const previous = this.#state.verdict
    const now = Date.now()

    const state = {
      verdict: next.verdict,
      label: presentation.label,
      detail: next.detail ?? presentation.detail,
      action: presentation.action,
      level: presentation.level,
      verified: next.verified === true,
      proof: next.proof ?? null,
      tools: next.tools ?? 0,
      studios: next.studios ?? [],
      layers: next.layers,
      at: now,
      changedAt: previous === next.verdict ? this.#state.changedAt : now,
      checks: this.#state.checks + 1,
    }
    this.#state = state

    if (previous !== next.verdict) {
      this.#history.push({ verdict: next.verdict, at: now })
      if (this.#history.length > 40) this.#history.shift()
      this.#log(
        `Studio 检测: ${previous} → ${next.verdict} (${state.label})` +
          `${state.verified ? ` [已验证: ${state.proof}]` : ''}` +
          `${state.action ? ` | 需要: ${state.action}` : ''}`,
      )
      this.#emit({ type: 'change', previous, state: this.state })
    }
    this.#emit({ type: 'state', state: this.state })
  }
}

export { PRESENTATION as VERDICT_PRESENTATION, VERIFY_TOOL }

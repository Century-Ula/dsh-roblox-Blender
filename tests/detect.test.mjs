// SPDX-License-Identifier: MIT
/**
 * Contract test for the Studio detector (v2, StudioCore-based).
 *
 * The detector's job is to turn a handful of engine signals into ONE verdict
 * with an action the user can follow. That mapping is exactly what this test
 * pins down: each verdict must agree with the layers it reports, and a real
 * (fake, here) tool call must back up "connected".
 *
 * Runs entirely offline against a fake bridge/engine - no Studio, no MCP child.
 *
 *   node tests/detect.test.mjs
 */
import { StudioDetector, VERDICTS } from '../lib/detect.js'

let failures = 0
const check = (label, ok, detail = '') => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? `  ${detail}` : ''}`)
}

/** Minimal facade shape the detector depends on. */
function fakeBridge({
  open = true,
  engineState = 'ready',
  tools = 10,
  studios = [{ id: 'studio-001', name: 'Test Place' }],
  listError = null,
  verify = { ok: true, proof: 'Studio Mode: Edit\nplace id: 123' },
} = {}) {
  const engine = {
    status: () => ({ state: engineState }),
    listStudios: async () => {
      if (listError) throw listError
      return studios
    },
    detectStudio: async () => verify,
  }
  return {
    isOpen: open,
    state: engineState,
    engine,
    tools: Array.from({ length: tools }, (_, index) => ({ name: `tool_${index}` })),
  }
}

async function probe(bridgeOptions) {
  const detector = new StudioDetector({ bridge: fakeBridge(bridgeOptions), intervalMs: 0, verify: true })
  return detector.detect({ force: true })
}

// ---- engine offline / starting -------------------------------------------
{
  const state = await probe({ open: false, engineState: 'closed' })
  check('offline engine reports engine-offline', state.verdict === VERDICTS.ENGINE_OFFLINE, state.verdict)
  check('offline engine carries an action', typeof state.action === 'string' && state.action.length > 0)
  check('offline engine reports no layers', Object.values(state.layers).every((value) => value === false))
}
{
  const state = await probe({ open: false, engineState: 'starting' })
  check('starting engine reports engine-starting', state.verdict === VERDICTS.ENGINE_STARTING, state.verdict)
}

// ---- MCP up but no tools -------------------------------------------------
{
  const state = await probe({ tools: 0 })
  check('engine up with no tools reports mcp-down', state.verdict === VERDICTS.MCP_DOWN, state.verdict)
}
{
  const error = Object.assign(new Error('engine is not ready'), { code: 'NOT_READY' })
  const state = await probe({ listError: error })
  check('a NOT_READY list failure reports mcp-down', state.verdict === VERDICTS.MCP_DOWN, state.verdict)
}
{
  const state = await probe({ listError: new Error('boom') })
  check('an unexpected list failure reports probe-unknown', state.verdict === VERDICTS.PROBE_UNKNOWN, state.verdict)
}

// ---- engine up, Studio not attached -------------------------------------
{
  const state = await probe({ studios: [] })
  check('no attached Studio reports studio-closed', state.verdict === VERDICTS.STUDIO_CLOSED, state.verdict)
  check(
    'studio-closed tells the user to enable MCP',
    /MCP/.test(state.action || ''),
    state.action,
  )
  check('studio-closed still reports the engine+mcp layers', state.layers.engine && state.layers.mcp && !state.layers.attached)
}

// ---- connected + verification -------------------------------------------
{
  const state = await probe({})
  check('an attached Studio reports connected', state.verdict === VERDICTS.CONNECTED, state.verdict)
  check('connected is proven by a real call', state.verified === true, String(state.proof))
  check('the proof names what the call returned', /Studio Mode/.test(String(state.proof)), state.proof)
  check('connected reports every layer', state.layers.engine && state.layers.mcp && state.layers.attached && state.layers.verified)
}
{
  const state = await probe({ verify: { ok: false, reason: 'get_studio_state failed' } })
  check('a connected Studio whose proof failed is still connected', state.verdict === VERDICTS.CONNECTED, state.verdict)
  check('but the failure is reported instead of a fake proof', state.verified === false, String(state.proof))
}
{
  const state = await probe({
    studios: [
      { id: 'studio-001', name: 'A' },
      { id: 'studio-002', name: 'B' },
    ],
  })
  check('multiple attached Studios are reported', state.verdict === VERDICTS.CONNECTED, state.verdict)
  check('multi-studio detail warns about studio_id', /studio_id/.test(state.detail || ''), state.detail)
}

// ---- transitions and history --------------------------------------------
{
  const bridge = fakeBridge({})
  const detector = new StudioDetector({ bridge, intervalMs: 0, verify: true })
  const transitions = []
  detector.subscribe((event) => {
    if (event.type === 'change') transitions.push(`${event.previous} → ${event.state.verdict}`)
  })
  await detector.detect({ force: true })
  check('first probe records a transition from engine-offline', transitions.length === 1, transitions.join(' | '))
  const before = transitions.length
  await detector.detect({ force: true })
  check('re-probing the same state reports no new transition', transitions.length === before)
  const state = detector.state
  check('state carries a timestamp, check count and history', state.at > 0 && state.checks === 2 && state.history.length === 1)
}

console.log(failures === 0 ? '\\nALL PASS' : `\\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)

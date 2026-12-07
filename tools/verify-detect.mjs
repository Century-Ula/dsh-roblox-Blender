// SPDX-License-Identifier: MIT
/**
 * Live check of lib/detect.js against StudioCore + Roblox Studio.
 *
 * Read-only: starts the engine, runs the same verification ladder the plugin
 * runs (list the attached Studios, then read one Studio's state) and prints
 * the verdict. Useful when the plugin's status looks wrong but Studio is fine:
 *
 *   node tools/verify-detect.mjs
 */
import { RobloxBridge } from '../lib/bridge.js'
import { StudioDetector } from '../lib/detect.js'

const bridge = new RobloxBridge({
  log: (m) => console.log(`  · ${m}`),
  logError: (m) => console.log(`  ! ${m}`),
  statusPollMs: 0,
})

bridge.start()

const deadline = Date.now() + 10_000
while (!bridge.isOpen && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 100))
}
if (!bridge.isOpen) {
  console.error(`engine did not become ready within 10s (${bridge.engine.status().state})`)
  process.exit(1)
}

const detector = new StudioDetector({
  bridge,
  log: (m) => console.log(`  · ${m}`),
  intervalMs: 0,
  verify: true,
})

const state = await detector.detect({ force: true, verify: true })
console.log(JSON.stringify({ verdict: state.verdict, verified: state.verified, proof: state.proof, layers: state.layers }, null, 2))

bridge.stop()
process.exit(state.verdict === 'connected' && state.verified ? 0 : 2)

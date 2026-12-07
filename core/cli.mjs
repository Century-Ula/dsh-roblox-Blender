#!/usr/bin/env node
// StudioCore CLI - drive the engine without DSH.
//
// Usage:
//   node core/cli.mjs status [--json]
//   node core/cli.mjs tools  [--json]
//   node core/cli.mjs call <tool> ['{"arg":1}'] [--studio <id>] [--timeout <ms>]
//   node core/cli.mjs detect [--studio <id>]
//
// Environment:
//   STUDIO_MCP_PATH   override StudioMCP.exe (handled by discovery)
//   STUDIO_CORE_CMD   test hook: command to spawn instead of StudioMCP
//   STUDIO_CORE_ARGS  test hook: JSON array of args for STUDIO_CORE_CMD
//   STUDIO_CORE_LOG   log file path (default: <plugin>/logs/core.log)
//
// Exit codes: 0 ok, 1 failure, 2 usage.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStudioCore } from './core.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')

function usage(message) {
  if (message) console.error(`error: ${message}`)
  console.error(
    'usage: node core/cli.mjs <status|tools|detect|call> [args]\n' +
      "  call <tool> [json] [--studio id] [--timeout ms]\n" +
      '  --json   machine-readable output\n' +
      '  --log <file>',
  )
  process.exit(2)
}

function parseArgs(argv) {
  const out = { _: [], json: false, studio: null, timeout: null, log: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') out.json = true
    else if (arg === '--studio') out.studio = argv[++i] || null
    else if (arg === '--timeout') out.timeout = Number(argv[++i]) || null
    else if (arg === '--log') out.log = argv[++i] || ''
    else out._.push(arg)
  }
  return out
}

function testLaunch() {
  const command = process.env.STUDIO_CORE_CMD
  if (!command) return null
  let args = []
  try {
    const parsed = JSON.parse(process.env.STUDIO_CORE_ARGS || '[]')
    if (Array.isArray(parsed)) args = parsed
  } catch {
    args = process.env.STUDIO_CORE_ARGS ? process.env.STUDIO_CORE_ARGS.split(' ') : []
  }
  return async () => ({ command, args })
}

async function main() {
  const argv = process.argv.slice(2)
  if (!argv.length) usage()
  const command = argv[0]
  const opts = parseArgs(argv.slice(1))
  const logDir = path.join(PLUGIN_ROOT, 'logs')
  const core = createStudioCore({
    logDir,
    logger: {
      debug: (m) => process.env.STUDIO_CORE_VERBOSE && console.error(`debug ${m}`),
      info: () => {},
      warn: (m) => console.error(`warn ${m}`),
      error: (m) => console.error(`error ${m}`),
      tail: () => [],
      close: () => {},
    },
    launch: testLaunch(),
    config: { logLevel: 'warn' },
  })

  try {
    if (command === 'status') {
      await core.start()
      const status = core.redactedStatus()
      if (opts.json) console.log(JSON.stringify(status, null, 2))
      else {
        console.log(`engine   : ${status.engine}  state=${status.state}  pid=${status.pid ?? '-'}`)
        console.log(`protocol : ${status.protocol || '-'}  restarts=${status.restarts}`)
        console.log(`tools    : ${status.tools.count} (${status.tools.names.slice(0, 8).join(', ')}${status.tools.count > 8 ? ', ...' : ''})`)
        console.log(`studio   : ${status.studio.connected ? `${status.studio.studio?.name || 'connected'} (${status.studio.studio_id})` : 'not detected'}`)
        if (status.lastError) console.log(`lastError: ${status.lastError}`)
      }
      const ok = status.ok || status.state === 'waiting-for-studio'
      await core.stop()
      process.exit(ok ? 0 : 1)
    }

    if (command === 'tools') {
      await core.start()
      const tools = core.tools
      if (opts.json) console.log(JSON.stringify(tools, null, 2))
      else {
        console.log(`# ${tools.length} tools`)
        for (const tool of tools) {
          const desc = tool.description ? ` - ${tool.description.split('\n')[0].slice(0, 120)}` : ''
          console.log(`${tool.name}${desc}`)
        }
      }
      await core.stop()
      process.exit(tools.length ? 0 : 1)
    }

    if (command === 'detect') {
      await core.start()
      const state = await core.detectStudio({ studioId: opts.studio, timeoutMs: opts.timeout || undefined })
      if (opts.json) console.log(JSON.stringify(state, null, 2))
      else {
        console.log(`ok=${state.ok} code=${state.code}${state.studioId ? ` studio=${state.studioId}` : ''}`)
        if (state.label) console.log(`studio: ${state.label}`)
        if (state.proof) console.log(`proof: ${state.proof.split('\n')[0].slice(0, 200)}`)
        if (state.reason) console.log(`reason: ${state.reason}`)
      }
      await core.stop()
      process.exit(state.ok ? 0 : 1)
    }

    if (command === 'call') {
      const tool = opts._[0]
      if (!tool) usage('call needs a tool name')
      let args = {}
      if (opts._[1]) {
        try {
          args = JSON.parse(opts._[1])
        } catch (error) {
          usage(`invalid JSON arguments: ${error.message}`)
        }
      }
      await core.start()
      const result = await core.callTool(tool, args, {
        studioId: opts.studio,
        timeoutMs: opts.timeout || undefined,
      })
      if (opts.json) console.log(JSON.stringify({ text: result.text, images: result.images.length, isError: result.isError }, null, 2))
      else {
        if (result.text) console.log(result.text)
        if (result.images.length) console.log(`[${result.images.length} image(s)]`)
        if (result.isError) console.error('tool reported isError=true')
      }
      await core.stop()
      process.exit(result.isError ? 1 : 0)
    }

    usage(`unknown command: ${command}`)
  } catch (error) {
    console.error(`error: ${error.message || error}`)
    await core.stop().catch(() => {})
    process.exit(1)
  }
}

main()

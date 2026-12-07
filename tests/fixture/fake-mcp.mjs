#!/usr/bin/env node
// Fake StudioMCP server for StudioCore tests.
//
// Speaks the same newline-delimited JSON-RPC as Roblox's StudioMCP.exe, minus
// the real Studio. Every behaviour is controlled by FAKE_MCP_* env vars so the
// tests can reproduce the production edge cases (empty tool list, protocol
// negotiation, crashes, slow calls, many studios).
//
// Env:
//   FAKE_MCP_PROTOCOLS=2024-11-05,2025-06-18  versions the server accepts
//   FAKE_MCP_EMPTY_LISTS=2                    tools/list calls that return [] first
//   FAKE_MCP_STUDIOS=1                        how many studios list_roblox_studios reports
//   FAKE_MCP_STATE_ERROR=1                    make get_studio_state return an error
//   FAKE_MCP_DELAY_MS=0                       artificial delay before any response
//   FAKE_MCP_REVERSE=1                        larger delay for lower ids (out-of-order)
//   FAKE_MCP_SILENT=1                         never answer (timeout tests)
//   FAKE_MCP_HANG_INIT=1                      never answer initialize

import process from 'node:process'

const env = process.env
const acceptedProtocols = (env.FAKE_MCP_PROTOCOLS || '2024-11-05,2025-06-18')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)
const emptyLists = Number(env.FAKE_MCP_EMPTY_LISTS || 0)
const studioCount = Number(env.FAKE_MCP_STUDIOS || 1)
const delayMs = Number(env.FAKE_MCP_DELAY_MS || 0)
const reverse = env.FAKE_MCP_REVERSE === '1'
const silent = env.FAKE_MCP_SILENT === '1'
const hangInit = env.FAKE_MCP_HANG_INIT === '1'

let toolsListCalls = 0
let initSequence = 0
let buffer = ''

function log(message) {
  process.stderr.write(`[fake-mcp] ${message}\n`)
}

function send(payload) {
  if (silent) return
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function studioId(index) {
  return `studio-${String(index + 1).padStart(3, '0')}-aaaa-bbbb`
}

function toolList() {
  return [
    { name: 'list_roblox_studios', description: 'List connected Studio instances.', inputSchema: { type: 'object', properties: {} } },
    { name: 'get_studio_state', description: 'Read the Studio state.', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } },
    { name: 'execute_luau', description: 'Run Luau.', inputSchema: { type: 'object', properties: { code: { type: 'string' }, studio_id: { type: 'string' } } } },
    { name: 'screen_capture', description: 'Capture the viewport.', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } },
    { name: 'echo', description: 'Echo JSON args.', inputSchema: { type: 'object', properties: {} } },
    { name: 'image', description: 'Return one image.', inputSchema: { type: 'object', properties: {} } },
    { name: 'big', description: 'Return a big text.', inputSchema: { type: 'object', properties: {} } },
    { name: 'slow', description: 'Respond after a delay.', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } } },
    { name: 'fail', description: 'Return isError.', inputSchema: { type: 'object', properties: {} } },
    { name: 'die', description: 'Exit the process without answering.', inputSchema: { type: 'object', properties: {} } },
  ]
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function rpcError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function textResult(text) {
  return { content: [{ type: 'text', text }], isError: false }
}

const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function handleCall(id, params) {
  const name = params?.name
  const args = params?.arguments || {}
  switch (name) {
    case 'list_roblox_studios': {
      const studios = Array.from({ length: studioCount }, (_, index) => ({
        id: studioId(index),
        name: `Fake Place ${index + 1}`,
        placeId: 1000 + index,
        mode: 'Edit',
      }))
      return reply(id, textResult(JSON.stringify({ studios })))
    }
    case 'get_studio_state': {
      if (env.FAKE_MCP_STATE_ERROR === '1') return rpcError(id, -32603, 'Studio is not connected')
      return reply(id, textResult('Current Studio Mode: Edit\nPlace ID: 1000\nPlay Mode: stopped'))
    }
    case 'echo':
      return reply(id, textResult(JSON.stringify(args)))
    case 'image':
      return reply(id, { content: [{ type: 'image', data: TINY_PNG, mimeType: 'image/png' }], isError: false })
    case 'big':
      return reply(id, textResult('x'.repeat(200_000)))
    case 'slow': {
      const wait = Number(args.ms || 400)
      setTimeout(() => reply(id, textResult(`slept ${wait}`)), wait)
      return
    }
    case 'fail':
      return reply(id, { content: [{ type: 'text', text: 'boom' }], isError: true })
    case 'die':
      log('die: exiting without a response')
      process.exit(7)
      return
    case 'execute_luau':
      return reply(id, textResult(`print("hi") -> executed (args=${JSON.stringify(args)})`))
    default:
      return rpcError(id, -32601, `Unknown tool: ${name}`)
  }
}

function handleMessage(message) {
  if (!message || typeof message !== 'object') return
  const { id, method, params } = message
  if (method === undefined) return // notification (initialized, cancelled, ...)
  if (silent) return
  if (method === 'initialize') {
    if (hangInit) return
    initSequence += 1
    const requested = params?.protocolVersion
    if (!acceptedProtocols.includes(requested)) {
      return rpcError(id, -32602, `Unsupported protocol version: ${requested}`)
    }
    return reply(id, {
      protocolVersion: requested,
      capabilities: { tools: {} },
      serverInfo: { name: 'fake-studiomcp', version: '0.0.1' },
    })
  }
  if (method === 'notifications/initialized') return
  if (method === 'tools/list') {
    toolsListCalls += 1
    if (toolsListCalls <= emptyLists) return reply(id, { tools: [] })
    return reply(id, { tools: toolList() })
  }
  if (method === 'tools/call') return handleCall(id, params)
  return rpcError(id, -32601, `Unknown method: ${method}`)
}

function schedule(message) {
  const id = Number(message?.id)
  const base = Number.isFinite(id) && reverse ? Math.max(0, 200 - id * 20) : 0
  const wait = Math.max(delayMs + base, 0)
  if (!wait) return handleMessage(message)
  setTimeout(() => handleMessage(message), wait)
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    try {
      schedule(JSON.parse(line))
    } catch {
      log(`non-JSON input: ${line.slice(0, 120)}`)
    }
  }
})
process.stdin.on('end', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
log('fake StudioMCP ready')

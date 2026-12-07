// StudioCore engine tests - run offline against tests/fixture/fake-mcp.mjs.
//
// These cover the parts that used to live in the GPL ZeroScript bridge:
// stdio framing, protocol negotiation, empty-tools retry, studio resolution,
// crash recovery and the engine facade. No real Studio is required.
//
//   node tests/core.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { StdioTransport, TransportError } from '../core/mcp/stdio.js'
import { McpSession, STATES } from '../core/mcp/session.js'
import { normalizeToolList, toolSummary, hasTool } from '../core/mcp/catalog.js'
import { parseStudioList, resolveStudioId, StudioError } from '../core/studio.js'
import { createStudioCore } from '../core/core.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FAKE = path.join(HERE, 'fixture', 'fake-mcp.mjs')
const silentLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

process.env.NODE_NO_WARNINGS = '1'

function fakeEnv(extra = {}) {
  return { ...process.env, ...extra }
}

function spawnFake(env = {}) {
  return { command: process.execPath, args: [FAKE], env: fakeEnv(env) }
}

function launchFor(env = {}) {
  return async () => spawnFake(env)
}

async function withTransport(env, fn) {
  const target = spawnFake(env)
  const transport = new StdioTransport({ ...target, logger: silentLogger })
  transport.start()
  try {
    return await fn(transport)
  } finally {
    await transport.stop().catch(() => {})
    await transport.killTree().catch(() => {})
  }
}

async function withSession(env, fn) {
  const session = new McpSession({ launch: launchFor(env), logger: silentLogger })
  try {
    await session.start()
    return await fn(session)
  } finally {
    await session.close().catch(() => {})
  }
}

test('catalog: drops nameless entries, dedupes names, defaults schema', () => {
  const tools = normalizeToolList([
    { name: 'a', description: ' A ', inputSchema: { type: 'object', properties: { x: {} } } },
    { name: 'a', description: 'duplicate' },
    { name: '', description: 'nameless' },
    { description: 'no name either' },
    null,
    'nope',
    { name: 'b' },
  ])
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['a', 'b'],
  )
  assert.equal(tools[0].description, 'A')
  assert.equal(tools[0].inputSchema.properties.x.type, undefined)
  assert.deepEqual(tools[1].inputSchema, { type: 'object', properties: {} })
  assert.equal(toolSummary(tools).count, 2)
  assert.equal(hasTool(tools, 'a'), true)
  assert.equal(hasTool(tools, 'zzz'), false)
  assert.deepEqual(normalizeToolList(undefined), [])
})

test('stdio: one JSON object per line, matched by id', async () => {
  await withTransport({ FAKE_MCP_DELAY_MS: '0' }, async (transport) => {
    const result = await transport.request('tools/list', {}, { timeoutMs: 5000 })
    assert.equal(Array.isArray(result.tools), true)
    assert.equal(result.tools.length, 10)
    assert.equal(transport.alive, true)
    assert.ok(transport.pid)
  })
})

test('stdio: out-of-order responses resolve the right request', async () => {
  await withTransport({ FAKE_MCP_REVERSE: '1' }, async (transport) => {
    const [first, second] = await Promise.all([
      transport.request('tools/call', { name: 'echo', arguments: { marker: 'one' } }, { timeoutMs: 5000 }),
      transport.request('tools/call', { name: 'echo', arguments: { marker: 'two' } }, { timeoutMs: 5000 }),
    ])
    assert.equal(first.content[0].text, JSON.stringify({ marker: 'one' }))
    assert.equal(second.content[0].text, JSON.stringify({ marker: 'two' }))
  })
})

test('stdio: timeout rejects with TIMEOUT and process stays usable', async () => {
  await withTransport({ FAKE_MCP_DELAY_MS: '400' }, async (transport) => {
    await assert.rejects(
      () => transport.request('tools/list', {}, { timeoutMs: 80 }),
      (error) => error instanceof TransportError && error.code === 'TIMEOUT',
    )
    const result = await transport.request('tools/list', {}, { timeoutMs: 5000 })
    assert.equal(result.tools.length, 10)
  })
})

test('session: negotiates a protocol version the server accepts', async () => {
  await withSession({ FAKE_MCP_PROTOCOLS: '2025-06-18' }, async (session) => {
    assert.equal(session.negotiatedVersion, '2025-06-18')
    assert.equal(session.state, STATES.READY)
    assert.equal(session.tools.length, 10)
    assert.equal(session.serverInfo.name, 'fake-studiomcp')
  })
})

test('session: retries tools/list until Studio advertises tools', async () => {
  await withSession({ FAKE_MCP_EMPTY_LISTS: '2' }, async (session) => {
    assert.equal(session.state, STATES.READY)
    assert.equal(session.tools.length, 10)
    assert.equal(session.toolsFetchCount, 3)
  })
})

test('session: callTool normalizes text, image and isError results', async () => {
  await withSession({}, async (session) => {
    const echo = await session.callTool('echo', { studio_id: 's1', n: 2 })
    assert.equal(echo.text, JSON.stringify({ studio_id: 's1', n: 2 }))
    assert.equal(echo.isError, false)

    const image = await session.callTool('image')
    assert.equal(image.images.length, 1)
    assert.equal(image.images[0].mimeType, 'image/png')
    assert.ok(image.images[0].data.length > 20)

    const failure = await session.callTool('fail')
    assert.equal(failure.isError, true)
    assert.equal(failure.text, 'boom')
  })
})

test('session: big payloads survive the line framing', async () => {
  await withSession({}, async (session) => {
    const result = await session.callTool('big')
    assert.equal(result.text.length, 200_000)
  })
})

test('session: a crashed MCP process degrades the session and restart recovers', async () => {
  await withSession({}, async (session) => {
    await assert.rejects(() => session.callTool('die', {}, { retryTransient: false }))
    // A dead transport is restarted lazily on the next call.
    const echo = await session.callTool('echo', { after: 'crash' })
    assert.equal(echo.text, JSON.stringify({ after: 'crash' }))
    assert.equal(session.state, STATES.READY)
    await session.restart('test recovery')
    assert.equal(session.state, STATES.READY)
    assert.equal(session.tools.length, 10)
    const recovered = await session.callTool('echo', { recovered: true })
    assert.equal(recovered.text, JSON.stringify({ recovered: true }))
  })
})

test('studio: parseStudioList tolerates plain JSON, fenced JSON and garbage', () => {
  const raw = ['{"studios":[{"id":"a","name":"Place A","placeId":7}]}', '{"studios":[]}', 'no json here']
  const parsed = raw.map((text) => parseStudioList({ text }).studios.length)
  assert.deepEqual(parsed, [1, 0, 0])
  const plain = parseStudioList({ text: JSON.stringify({ studios: [{ id: 'a', name: 'A' }] }) })
  assert.equal(plain.studios[0].placeId, null)
})

test('studio: resolveStudioId auto-selects one, refuses zero and many', () => {
  const one = [{ id: 's1', name: 'One', placeId: 1 }]
  const many = [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }]
  assert.equal(resolveStudioId(one, null), 's1')
  assert.equal(resolveStudioId(many, 's2'), 's2')
  assert.throws(() => resolveStudioId([], null), (error) => error instanceof StudioError && error.code === 'NO_STUDIO')
  assert.throws(
    () => resolveStudioId(many, null),
    (error) => error instanceof StudioError && error.code === 'MULTI_STUDIO' && error.studios.length === 2,
  )
})

test('studio: detectStudio verifies a real read against one studio', async () => {
  const core = createStudioCore({ logger: silentLogger, launch: launchFor({ FAKE_MCP_STUDIOS: '1' }) })
  try {
    await core.start()
    const state = await core.detectStudio()
    assert.equal(state.ok, true)
    assert.equal(state.code, 'VERIFIED')
    assert.equal(state.studioId, 'studio-001-aaaa-bbbb')
    assert.match(state.proof, /Studio Mode: Edit/)
    assert.equal(core.status().studio.connected, true)
  } finally {
    await core.stop()
  }
})

test('studio: detectStudio reports NO_STUDIO and MULTI_STUDIO clearly', async () => {
  const none = createStudioCore({ logger: silentLogger, launch: launchFor({ FAKE_MCP_STUDIOS: '0' }) })
  try {
    await none.start()
    const state = await none.detectStudio()
    assert.equal(state.ok, false)
    assert.equal(state.code, 'NO_STUDIO')
    assert.match(state.reason, /No Roblox Studio connected/i)
  } finally {
    await none.stop()
  }

  const many = createStudioCore({ logger: silentLogger, launch: launchFor({ FAKE_MCP_STUDIOS: '2' }) })
  try {
    await many.start()
    const state = await many.detectStudio()
    assert.equal(state.ok, false)
    assert.equal(state.code, 'MULTI_STUDIO')
    assert.equal(state.studios.length, 2)
    assert.match(state.reason, /pass studio_id/i)
    const picked = await many.detectStudio({ studioId: 'studio-002-aaaa-bbbb' })
    assert.equal(picked.ok, true)
    assert.equal(picked.studioId, 'studio-002-aaaa-bbbb')
  } finally {
    await many.stop()
  }
})

test('core: facade start/status/callTool/stop round-trip', async () => {
  const core = createStudioCore({ logger: silentLogger, launch: launchFor({}) })
  try {
    const started = await core.start()
    assert.equal(started.ok, true)
    assert.equal(started.state, STATES.READY)
    assert.equal(started.tools.count, 10)
    assert.equal(started.tools.hasLuau, true)
    assert.equal(core.hasTool('execute_luau'), true)

    const status = core.redactedStatus()
    assert.equal(status.engine, '2.0.0')
    assert.equal(status.ready, true)
    assert.ok(status.pid)
    assert.equal(status.protocol, '2024-11-05')

    const result = await core.callTool('execute_luau', { code: 'print("hi")' })
    assert.match(result.text, /executed/)

    const retried = await core.callTool('echo', { studio_id: 'explicit' })
    assert.equal(retried.text, JSON.stringify({ studio_id: 'explicit' }))
  } finally {
    await core.stop()
  }
  assert.equal(core.status().state, 'idle')
})

test('core: health check surfaces a broken studio without throwing', async () => {
  const core = createStudioCore({ logger: silentLogger, launch: launchFor({ FAKE_MCP_STATE_ERROR: '1' }) })
  try {
    await core.start()
    const health = await core.healthCheck()
    assert.equal(health.ok, false)
    assert.equal(health.code, 'NOT_READY')
  } finally {
    await core.stop()
  }
})

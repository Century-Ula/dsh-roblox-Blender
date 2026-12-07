// SPDX-License-Identifier: MIT
/**
 * Dev server: mounts the console routes on a plain node:http server so the
 * page can be opened (and screenshotted) without installing the DSH plugin.
 *
 *   node tests/serve_console.mjs [port]
 */
import http from 'node:http'
import { RobloxBridge } from '../lib/bridge.js'
import { createConsoleRoutes } from '../lib/routes.js'

const port = Number(process.argv[2]) || 17890

const bridge = new RobloxBridge({ log: (m) => console.log(`  · ${m}`) })
const handler = createConsoleRoutes({
  bridge,
  bridgeDir: () => bridge.engine.status()?.discovery?.versionDir || '',
  launchBridge: async () => {
    bridge.start()
    return { started: !bridge.isOpen, reason: bridge.isOpen ? 'already-running' : 'starting', how: 'studio-core' }
  },
  log: (m) => console.log(`  · ${m}`),
})

const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const hasBody = chunks.length > 0
  const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: hasBody && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined,
  })
  const response = await handler(request)
  if (!response) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not a roblox-blender route')
    return
  }
  res.writeHead(response.status, Object.fromEntries(response.headers))
  if (!response.body) return res.end()
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    res.write(Buffer.from(value))
  }
  res.end()
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Roblox & Blender console dev server: http://127.0.0.1:${port}/roblox-blender`)
  bridge.start()
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    handler.dispose()
    bridge.stop()
    server.close(() => process.exit(0))
  })
}

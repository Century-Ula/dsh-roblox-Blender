// StudioCore MCP tool catalog - normalizes `tools/list` output into the shape
// the rest of the engine (and the DSH adapter) uses.
//
// Original implementation. No code is taken from ZeroScript-Free (GPL-3.0);
// see docs/ARCHITECTURE.md for the clean-room notes.
//
// StudioMCP tool entries look like:
//   { name, description, inputSchema: { type: 'object', properties, required } }
// Some builds omit description or inputSchema entirely, and a few historical
// builds returned duplicate names, so everything here is defensive.

const EMPTY_SCHEMA = Object.freeze({ type: 'object', properties: {} })

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Normalize one raw tool entry, or null when it is unusable. */
export function normalizeTool(raw) {
  if (!isPlainObject(raw)) return null
  const name = cleanString(raw.name)
  if (!name) return null
  const description = cleanString(raw.description)
  const inputSchema = isPlainObject(raw.inputSchema) ? raw.inputSchema : EMPTY_SCHEMA
  const annotations = isPlainObject(raw.annotations) ? raw.annotations : undefined
  const tool = { name, description, inputSchema }
  if (annotations) tool.annotations = annotations
  return tool
}

/**
 * Normalize a `tools/list` array.
 * Drops entries without a name, dedupes by name (first wins), and keeps a
 * stable order so the console/DSH tool list does not jump around.
 */
export function normalizeToolList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const tools = []
  for (const raw of list) {
    const tool = normalizeTool(raw)
    if (!tool) continue
    if (seen.has(tool.name)) continue
    seen.add(tool.name)
    tools.push(tool)
  }
  return tools
}

/** name -> tool map (handy for calls and for `hasTool`). */
export function toolMap(tools) {
  const map = new Map()
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (tool && tool.name) map.set(tool.name, tool)
  }
  return map
}

export function hasTool(tools, name) {
  if (!name) return false
  return toolMap(tools).has(name)
}

export function findTool(tools, name) {
  if (!name) return null
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (tool && tool.name === name) return tool
  }
  return null
}

/** Sort tools by name without touching the caller's array. */
export function sortTools(tools) {
  return [...(Array.isArray(tools) ? tools : [])].sort((a, b) => a.name.localeCompare(b.name))
}

/** Short capability summary used by `/api/status` and `cli status`. */
export function toolSummary(tools) {
  const list = Array.isArray(tools) ? tools : []
  return {
    count: list.length,
    names: list.map((tool) => tool.name),
    hasStudioTools: list.some((tool) => tool.name === 'list_roblox_studios' || tool.name === 'get_studio_state'),
    hasLuau: list.some((tool) => tool.name === 'execute_luau'),
    hasCapture: list.some((tool) => tool.name === 'screen_capture'),
  }
}

/**
 * Build a compact model-facing description line.
 * Kept separate from the tools.js adapter so the engine stays presentation-free.
 */
export function describeTools(tools, { max = 120 } = {}) {
  const list = Array.isArray(tools) ? tools : []
  const lines = list.slice(0, max).map((tool) => {
    const desc = tool.description ? ` - ${tool.description.split('\n')[0].slice(0, 140)}` : ''
    return `${tool.name}${desc}`
  })
  const rest = list.length - Math.min(list.length, max)
  if (rest > 0) lines.push(`... and ${rest} more`)
  return lines.join('\n')
}

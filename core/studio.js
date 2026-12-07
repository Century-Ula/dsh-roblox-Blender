// StudioCore studio registry - which Roblox Studio instances the MCP server can
// see, which one a call should target, and a proof that a real read works.
//
// Original implementation (clean-room); see docs/ARCHITECTURE.md.

const STUDIO_STATE_TOOL = 'get_studio_state'
const STUDIO_LIST_TOOL = 'list_roblox_studios'

export class StudioError extends Error {
  constructor(message, { code = 'STUDIO_ERROR', studios = [], cause } = {}) {
    super(message)
    this.name = 'StudioError'
    this.code = code
    if (studios.length) this.studios = studios
    if (cause) this.cause = cause
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function textOf(result) {
  if (!result) return ''
  if (typeof result === 'string') return result
  if (typeof result.text === 'string') return result.text
  return ''
}

/**
 * Pull a JSON object out of a tool text result.
 * StudioMCP returns plain JSON, but some builds wrap it in a code fence or
 * prepend a human sentence, so try strict JSON first and then the first
 * balanced {...} block.
 */
function extractJson(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    /* fall through */
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim())
    } catch {
      /* fall through */
    }
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      /* not JSON */
    }
  }
  return null
}

function normalizeStudio(entry) {
  if (!isPlainObject(entry)) return null
  const id = String(entry.id || entry.studio_id || entry.studioId || '').trim()
  if (!id) return null
  return {
    id,
    name: String(entry.name || entry.place_name || entry.placeName || entry.place || '').trim(),
    placeId: entry.placeId ?? entry.place_id ?? null,
    mode: entry.mode || entry.studioMode || entry.studio_mode || '',
    raw: entry,
  }
}

/** Parse `list_roblox_studios` output into `{studios, raw}`. */
export function parseStudioList(result) {
  const text = textOf(result)
  if (!text) return { studios: [], raw: result }
  const json = extractJson(text)
  const candidates = Array.isArray(json?.studios)
    ? json.studios
    : Array.isArray(json)
      ? json
      : []
  const studios = candidates.map(normalizeStudio).filter(Boolean)
  return { studios, raw: result, json }
}

/** Call `list_roblox_studios` and return normalized studios. */
export async function listStudios(session, { timeoutMs = 20_000 } = {}) {
  const result = await session.callTool(STUDIO_LIST_TOOL, {}, { timeoutMs, retryTransient: true })
  return parseStudioList(result)
}

/**
 * Decide which studio_id a call should use.
 * - explicit id: returned as-is (the server validates it)
 * - exactly one studio: that id is used automatically
 * - no studio: StudioError NO_STUDIO
 * - several studios: StudioError MULTI_STUDIO with the list for the caller
 */
export function resolveStudioId(studios, explicit) {
  const wanted = typeof explicit === 'string' ? explicit.trim() : ''
  if (wanted) return wanted
  if (!studios.length) {
    throw new StudioError(
      'No Roblox Studio connected. Open a place in Studio and enable its MCP server (Assistant AI -> Manage MCP Servers -> Enable Studio as MCP Server).',
      { code: 'NO_STUDIO' },
    )
  }
  if (studios.length === 1) return studios[0].id
  const lines = studios.map((studio) => ` - ${studio.id}${studio.name ? `  (${studio.name})` : ''}`)
  throw new StudioError(
    `${studios.length} Roblox Studio instances are connected; pass studio_id to target one:\n${lines.join('\n')}`,
    { code: 'MULTI_STUDIO', studios },
  )
}

function describeStudio(studio) {
  if (!studio) return ''
  const parts = [studio.name, studio.placeId ? `placeId ${studio.placeId}` : '']
  return parts.filter(Boolean).join(', ')
}

/**
 * Prove that a real Studio read works. `get_studio_state` is a cheap read that
 * needs a live Studio backend, so success here is stronger than `tools/list`.
 */
export async function verifyStudio(session, { studioId, timeoutMs = 20_000 } = {}) {
  const args = studioId ? { studio_id: studioId } : {}
  let result
  try {
    result = await session.callTool(STUDIO_STATE_TOOL, args, { timeoutMs, retryTransient: true })
  } catch (error) {
    return { verified: false, reason: error.message || String(error), studioId, error }
  }
  const text = textOf(result)
  const looksLikeStudio = /studio mode|place id|placeid|studio:/i.test(text)
  return {
    verified: looksLikeStudio,
    proof: text.slice(0, 400),
    mode: (text.match(/studio mode:\s*([A-Za-z ]+)/i) || [])[1]?.trim() || '',
    studioId: studioId || null,
    result,
  }
}

/**
 * One-stop: list studios, pick one, verify it.
 * Returns `{ok, studioId, studios, studio, proof, mode, reason}`.
 */
export async function detectStudio(session, { studioId: explicit, timeoutMs = 20_000 } = {}) {
  const listed = await listStudios(session, { timeoutMs })
  const studios = listed.studios
  let chosen
  try {
    chosen = resolveStudioId(studios, explicit)
  } catch (error) {
    if (error instanceof StudioError) {
      return { ok: false, code: error.code, reason: error.message, studios, studioId: null }
    }
    throw error
  }
  const studio = studios.find((entry) => entry.id === chosen) || null
  const verified = await verifyStudio(session, { studioId: chosen, timeoutMs })
  if (!verified.verified) {
    return {
      ok: false,
      code: 'NOT_READY',
      reason: `Studio answered but is not in a readable state: ${verified.reason || 'no studio state returned'}`,
      studios,
      studioId: chosen,
      studio,
    }
  }
  return {
    ok: true,
    code: 'VERIFIED',
    studioId: chosen,
    studios,
    studio,
    proof: verified.proof,
    mode: verified.mode,
    label: describeStudio(studio),
  }
}

/** Shape used by `/api/status` and `cli status`. */
export function studioSummary(state) {
  if (!state) return { connected: false, studios: [] }
  return {
    connected: Boolean(state.ok),
    detected: Boolean(state.ok),
    studio_id: state.studioId || null,
    studio: state.studio
      ? { id: state.studio.id, name: state.studio.name, placeId: state.studio.placeId }
      : null,
    mode: state.mode || '',
    proof: state.proof || '',
    reason: state.reason || '',
    studios: (state.studios || []).map((entry) => ({
      id: entry.id,
      name: entry.name,
      placeId: entry.placeId,
    })),
  }
}

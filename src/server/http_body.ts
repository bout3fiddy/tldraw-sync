import { assert } from '../shared/assert'
import { image_size_bytes_max } from '../shared/constants'
import { video_bytes_max } from '../shared/chat_video'
import type { BoardLookupFailure } from './board_registry'

type Body = { ok: true; value: unknown } | { ok: false; response: Response }

export function lookup_error(lookup: BoardLookupFailure): Response {
  if (lookup.kind === 'not_found') {
    return json_error(404, 'unknown_session', 'No board has that session id. List the boards.')
  }

  if (lookup.kind === 'busy') {
    return json_error(503, 'boards_busy', 'Every open board is in use. Close an unused board.')
  }

  assert(lookup.kind === 'damaged', 'every lookup failure is handled')
  return json_error(503, 'storage_damaged', `${lookup.message} Nothing was overwritten.`)
}

export function json_error(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  assert(status >= 400 && status < 600, 'an error has an error status')
  assert(/^[a-z_]+$/.test(code) && message.endsWith('.'), 'an error has a code and a sentence')
  return Response.json(
    { ...extra, code, message },
    { status, headers: { 'cache-control': 'no-store' } },
  )
}

// Reject before allocating. The HTTP server also enforces its own maximum request body size.
export async function body_read(request: Request, size_bytes_max: number): Promise<Body> {
  assert(size_bytes_max > 0 && size_bytes_max <= image_size_bytes_max, 'bounded JSON body')
  const refusal = headers_refusal(request, size_bytes_max)

  if (refusal !== null) {
    await body_discard(request)
    return { ok: false, response: refusal }
  }

  const bytes = new Uint8Array(await request.arrayBuffer())

  if (bytes.byteLength > size_bytes_max) {
    return { ok: false, response: too_large_error(size_bytes_max) }
  }

  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return { ok: true, value }
  } catch {
    return { ok: false, response: json_error(400, 'invalid_json', 'The body is not valid JSON.') }
  }
}

function headers_refusal(request: Request, size_bytes_max: number): Response | null {
  const content_type = request.headers.get('content-type') ?? ''

  if (!content_type.startsWith('application/json')) {
    return json_error(415, 'not_json', 'Send application/json.')
  }

  const size_declared = Number(request.headers.get('content-length') ?? 'NaN')

  if (!Number.isSafeInteger(size_declared) || size_declared < 0) {
    return json_error(411, 'length_required', 'Send Content-Length.')
  }

  return size_declared > size_bytes_max ? too_large_error(size_bytes_max) : null
}

function too_large_error(size_bytes_max: number): Response {
  return json_error(413, 'too_large', `The body exceeds ${size_bytes_max} bytes.`)
}

// Drain before responding so a refused upload receives the error rather than a connection reset.
// A refused video is drained as far as it said it goes: the browser is sending it regardless.
export async function body_discard(
  request: Request,
  size_bytes_max = image_size_bytes_max,
): Promise<void> {
  assert(size_bytes_max > 0 && size_bytes_max <= video_bytes_max, 'a drain is bounded')

  if (request.body === null) return

  const reader = request.body.getReader()
  let size_bytes = 0

  try {
    while (size_bytes <= size_bytes_max) {
      const chunk = await reader.read()

      if (chunk.done) return

      size_bytes += chunk.value.byteLength
    }

    await reader.cancel()
  } catch {
    // The sender went away mid-body. There is nobody left to hear the refusal.
  }
}

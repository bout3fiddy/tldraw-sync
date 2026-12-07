import { Socket } from 'node:net'
import { assert } from '../shared/assert'
import { selection_delivery_valid } from '../shared/chat_selection'
import { event_request_complete, reply_text_valid, type BoardEvent } from '../shared/whiteboard'
import { receiver_endpoint } from './receiver_endpoint'

export const wake_frame_bytes_max = 32 * 1024
const deadline_ms = 30_000

type WakeResult =
  | { kind: 'contended' }
  | { kind: 'completed'; reply: string }
  | { kind: 'not_started'; reason: 'unavailable' | 'endpoint' }
  | { kind: 'uncertain'; reason: 'transport' | 'output' }

export function wake_frame(session: string, event: BoardEvent) {
  const { id, kind, request_id, text, selection, selected_shapes } = event
  const include_sketch = event.include_sketch !== false
  assert(kind === 'sketch_notify' && !event.unpolled, 'expose only fenced live requests')
  assert(
    selection_delivery_valid(selection, selected_shapes, include_sketch, session),
    'only the exact attached shape records may leave the board',
  )
  assert(event_request_complete(event), 'the attached content is complete')
  assert(!event.crop || event.crop.session === session, 'the image belongs to this board')
  assert(!event.voice || event.voice.session === session, 'the recording belongs to this board')
  assert(!event.video || event.video.session === session, 'the video belongs to this board')
  const sketch_hash = include_sketch ? event.sketch_hash : undefined
  const frame =
    JSON.stringify({
      version: event.crop || event.voice || event.video ? 2 : 1,
      crop: event.crop,
      crops: event.crops,
      voice: event.voice,
      video: event.video,
      session,
      id,
      kind,
      request_id,
      text,
      include_sketch,
      sketch_hash,
      selection,
      selected_shapes,
    }) + '\n'
  assert(Buffer.byteLength(frame) <= wake_frame_bytes_max, 'one bounded request per connection')
  return frame
}

function response(bytes: Buffer, session: string, id: string): WakeResult {
  const invalid = { kind: 'uncertain', reason: 'output' } as const

  if (bytes.indexOf(10) !== bytes.length - 1 || !bytes.length) return invalid

  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))

    if (
      value?.version !== 1 ||
      value.session !== session ||
      value.id !== id ||
      Object.keys(value).length !== 4 ||
      !reply_text_valid(value.reply)
    )
      return invalid

    return { kind: 'completed', reply: value.reply }
  } catch {
    return invalid
  }
}

const unavailable = { kind: 'not_started', reason: 'unavailable' } as const
const unsafe = { kind: 'not_started', reason: 'endpoint' } as const

// The caller's synchronous prepare commits the attempt *after* connect and *before* any bytes.
// From that point no socket outcome, except one complete correlated response, proves delivery.
export function receiver_send(
  name: string,
  session: string,
  id: string,
  signal: AbortSignal,
  prepare: () => string | null,
): Promise<WakeResult> {
  let endpoint

  try {
    endpoint = receiver_endpoint(name)
  } catch (error) {
    return Promise.resolve(
      (error as NodeJS.ErrnoException).code === 'ENOENT' ? unavailable : unsafe,
    )
  }

  const socket = new Socket()
  return new Promise((resolve, reject) => {
    const bytes = Buffer.allocUnsafe(wake_frame_bytes_max)
    let size = 0
    let started = false
    let done = false
    const finish = (result: WakeResult | Error) => {
      if (done) return

      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      socket.destroy()

      if (result instanceof Error) reject(result)
      else resolve(result)
    }
    const stop = () => finish(started ? { kind: 'uncertain', reason: 'transport' } : unavailable)
    const timer = setTimeout(stop, deadline_ms)
    socket.on('error', stop).on('close', stop)
    socket.on('data', (chunk: Buffer) => {
      if (!started || size + chunk.length > bytes.length) {
        return finish({ kind: 'uncertain', reason: 'output' })
      }

      size += chunk.copy(bytes, size)
    })
    socket.once('end', () => finish(response(bytes.subarray(0, size), session, id)))
    signal.addEventListener('abort', stop, { once: true })

    if (signal.aborted) return stop()

    socket.connect(endpoint, () => {
      if (done) return

      try {
        const frame = prepare()

        if (frame === null) return finish({ kind: 'contended' })

        started = true
        socket.write(frame)
      } catch (error) {
        finish(error instanceof Error ? error : Error('Wake preparation failed.'))
      }
    })
  })
}

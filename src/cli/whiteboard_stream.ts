// An answer told as it is written. The agent's words are piped in as they are produced; the
// board's chat shows them growing, and what has arrived when the pipe closes is the answer.
// The person reads the first words while the rest is still on its way.

import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import {
  reply_text_valid,
  whiteboard_path,
  whiteboard_protocol,
  type Binding,
} from '../shared/whiteboard'
import { api_request, type ApiAnswer } from './board_client'
import { failure, success, type Outcome } from './output'
import { binding_headers } from './whiteboard_scope'

// Often enough to read as writing; each telling is saved by the board before it is shown.
export const draft_pace_ms = 150

type Chunks = AsyncIterable<Uint8Array | string>

export async function answer_stream(
  port: number,
  binding: Binding,
  event: string,
  refusal: (answer: ApiAnswer) => Outcome,
  input: Chunks = process.stdin,
): Promise<Outcome> {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const query = `protocol=${whiteboard_protocol}&${board_query(binding.session)}`
  const route = `${whiteboard_path}ack?${query}`
  const tell = (state: string, fields: { message?: string; draft?: string } = {}) =>
    api_request(port, route, JSON.stringify({ event, state, ...fields }), binding_headers(binding))

  // From wherever the request stands, to working. A step already taken is refused, and is no
  // matter: if the request is not this agent's to answer, the answer itself is refused below.
  await tell('received')
  await tell('working')
  let text = ''
  let shown = ''
  let flying: Promise<unknown> | null = null
  const show = () => {
    const draft = text.trimEnd()

    if (flying !== null || draft === shown || draft === '' || !reply_text_valid(draft)) return

    shown = draft
    flying = tell('working', { draft }).finally(() => {
      flying = null
    })
  }
  const pace = setInterval(show, draft_pace_ms)
  const decoder = new TextDecoder('utf-8')

  try {
    for await (const chunk of input) {
      text += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    }
  } finally {
    clearInterval(pace)
  }

  await flying
  const message = (text + decoder.decode()).trim()

  if (message === '' || !reply_text_valid(message)) {
    return failure('usage_error', 'The answer piped in is 1 to 4000 characters.', {
      action: 'fix_usage',
      command: 'tldraw-sync whiteboard-ack --help',
    })
  }

  const answer = await tell('updated', { message })

  if (answer.kind !== 'answer' || answer.status !== 200) return refusal(answer)

  const data = { session: binding.session, event, state: 'updated' }
  assert(answer.body.event === event, 'the board names the request it ended')
  return success('acknowledged', JSON.stringify(data), binding.session, data)
}

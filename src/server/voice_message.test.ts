// A recording is committed with its request, handed only to the member the request reached,
// kept across a restart, and let go when the request is answered.

import { expect, test } from 'bun:test'
import { voice_bytes_max, voice_ref_valid } from '../shared/chat_voice'
import { chat_item } from '../shared/board_chat'
import { request_frame, request_line } from '../shared/request_stream'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardEvents } from './board_events'
import { BoardRegistry } from './board_registry'
import { voice_decode } from './crop_images'
import { whiteboard_route } from './http_whiteboard'
import { wake_frame } from './local_wake'
import { early_kept_ms, VoiceEarly } from './voice_early'

// The first bytes of each container, then sound the board never looks at.
const webm = (seed: number, length = 64) =>
  Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(length, seed)]).toString('base64')
const mp4 = Buffer.concat([
  Buffer.from('00000018', 'hex'),
  Buffer.from('ftypmp42'),
  Buffer.alloc(32, 7),
])

function setup() {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const owner = 'voice-test'
  const key = '1'.repeat(64)
  const link = registry.link(owner)

  if (link.kind !== 'created') throw Error('No test board')

  const session = link.session.id
  const token = registry.credential(key, session, owner)
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') throw Error('No test room')

  const visit = (action: string, body?: object, target = session) => {
    const address = `http://localhost/api/whiteboard/${action}${action.includes('?') ? '&' : '?'}`
    const data = body ? JSON.stringify(body) : undefined
    const req = new Request(`${address}session=${target}`, {
      method: body ? 'POST' : 'GET',
      headers: data
        ? { 'content-type': 'application/json', 'content-length': `${data.length}` }
        : { authorization: `Bearer ${token}`, 'x-board-owner': owner, 'x-board-crops': '1' },
      body: data,
    })
    return whiteboard_route(req, registry, target, key, !body)
  }
  const voice = { session, type: 'audio/webm', seconds: 2.5, audio: webm(1) }
  const body = {
    voice,
    kind: 'sketch_notify',
    include_sketch: false,
    request_id: '00000000-0000-7100-8000-000000000001',
  }
  const disk = env.disks.get(session)!
  return { registry, session, binding: { session, owner, token }, body, visit, disk, key }
}

test('a recording is saved with its request and served to its agent until answered', async () => {
  const { session, body, visit, disk, binding, registry } = setup()
  const sent = await (await visit('event/voice', body)).json()
  expect(sent.voice).toMatchObject({ session, type: 'audio/webm', seconds: 2.5, bytes: 68 })
  expect(voice_ref_valid(sent.voice, session)).toBe(true)
  const fetch = () => visit(`voice?event=${sent.id}`)

  // Not delivered, it is nobody's to hear. A retry is the same request; other sound is not.
  expect((await fetch()).status).toBe(404)
  expect(await (await visit('event/voice', body)).json()).toEqual(sent)
  const other = { ...body, voice: { ...body.voice, audio: webm(2) } }
  expect((await visit('event/voice', other)).status).toBe(409)

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') throw Error('No test room')

  const event = lookup.board.events.stream_next(new Set())!
  const frame = request_frame(session, binding.owner, event)
  expect(JSON.parse(request_line(frame, binding)!).voice).toEqual(sent.voice)
  expect(frame.includes(body.voice.audio)).toBe(false)

  // A board newer than its listener may say more of the recording than the listener knows: the
  // listener reads the request still, passing on only what it knows, and listens on.
  const newer = JSON.parse(frame)
  newer.voice = { ...newer.voice, heard_from: 'later' }
  expect(JSON.parse(request_line(JSON.stringify(newer), binding)!).voice).toEqual(sent.voice)
  expect(JSON.parse(wake_frame(session, event))).toMatchObject({ version: 2, voice: sent.voice })
  expect(chat_item(event)).toMatchObject({ voiced: 2.5, text: null })
  const served = await fetch()
  expect(served.headers.get('content-type')).toBe('audio/webm')
  expect(served.headers.get('x-voice-sha256')).toBe(sent.voice.sha256)
  expect(Buffer.from(await served.arrayBuffer()).toString('base64')).toBe(body.voice.audio)

  // Kept across a restart; gone, bytes and all, once the request is answered.
  const restored = BoardEvents.open(disk)
  expect(restored.voice_audio(sent.id)?.bytes.toString('base64')).toBe(body.voice.audio)
  restored.ack(sent.id, 'received')
  restored.ack(sent.id, 'updated', 'Heard you.')
  expect(BoardEvents.open(disk).voice_audio(sent.id)).toBeNull()
  expect(Buffer.from(disk.read('events.state')!).includes(body.voice.audio)).toBe(false)
  registry.close()
})

test('only a bounded recording of this board, in a known container, is taken', async () => {
  const { body, visit, disk, session, registry } = setup()
  const other = registry.link('other')

  if (other.kind !== 'created') throw Error('No second board')

  for (const voice of [
    { ...body.voice, audio: Buffer.from('not sound at all').toString('base64') },
    { ...body.voice, type: 'audio/mp4' },
    { ...body.voice, type: 'audio/wav' },
    { ...body.voice, seconds: 0 },
    { ...body.voice, seconds: 500 },
    { ...body.voice, session: other.session.id },
    { ...body.voice, audio: webm(1, voice_bytes_max) },
    { ...body.voice, extra: 1 },
  ]) {
    expect((await visit('event/voice', { ...body, voice })).status).toBe(400)
  }

  // A recording goes alone, by its own route, and never with the sketch.
  expect((await visit('event/v2', body)).status).toBe(400)
  expect((await visit('event/crop', body)).status).toBe(400)
  expect((await visit('event/voice', { ...body, include_sketch: true })).status).toBe(400)
  expect(disk.read('events.state')).toBeNull()
  const spoken = { session, type: 'audio/mp4', seconds: 61, audio: mp4.toString('base64') }
  expect(voice_decode(spoken, session)?.ref.type).toBe('audio/mp4')
  expect((await visit('event/voice', { ...body, voice: spoken, text: 'and this' })).ok).toBe(true)
  registry.close()
})

test('a recording reaches the listener while it is said, and its message names it', async () => {
  const { body, visit, session, binding, registry } = setup()
  const draft = '0190a0b0-0000-4000-8000-0000000000aa'
  const sound = (seed: number) => Buffer.alloc(24, seed).toString('base64')
  const piece = (n: number, audio: string, id = draft) =>
    visit('voice/early', { draft: id, n, audio })
  const hear = (heard = '', pieces = 0, wait = false) =>
    visit(`voice/hear?draft=${heard}&pieces=${pieces}${wait ? '&wait=1' : ''}`)

  // The first piece opens a recording; each after follows the last kept.
  expect((await piece(0, sound(1))).status).toBe(400)
  expect((await piece(0, webm(1), 'not-a-draft')).status).toBe(400)
  expect((await piece(0, webm(1))).status).toBe(200)
  expect((await piece(2, sound(3))).status).toBe(409)
  expect((await piece(1, sound(2))).status).toBe(200)

  // The listener is handed it whole so far, and nothing more until it grows.
  const first = await hear()
  expect(first.headers.get('x-voice-draft')).toBe(draft)
  expect(first.headers.get('x-voice-pieces')).toBe('2')
  expect(first.headers.get('content-type')).toBe('audio/webm')
  const whole = Buffer.concat([Buffer.from(webm(1), 'base64'), Buffer.from(sound(2), 'base64')])
  expect(Buffer.from(await first.arrayBuffer())).toEqual(whole)
  expect((await hear(draft, 2)).status).toBe(204)
  const held = hear(draft, 2, true)
  expect((await piece(2, sound(3))).status).toBe(200)
  expect((await held).headers.get('x-voice-pieces')).toBe('3')

  // The message itself is whole, and names the draft its sound came in as, for the ear.
  const early = { ...body, voice: { ...body.voice, early: draft } }
  const sent = await (await visit('event/voice', early)).json()
  expect(sent.voice.early).toBe(draft)
  expect((await hear()).status).toBe(204)
  expect((await piece(3, sound(4))).status).toBe(409)
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') throw Error('No test room')

  const event = lookup.board.events.stream_next(new Set())!
  const line = JSON.parse(request_line(request_frame(session, binding.owner, event), binding)!)
  expect(line.voice.early).toBe(draft)
  const odd = { ...body, request_id: '00000000-0000-7100-8000-000000000002' }
  const named = (early: unknown) =>
    visit('event/voice', { ...odd, voice: { ...body.voice, early } })
  expect((await named('nope')).status).toBe(400)
  expect((await named(7)).status).toBe(400)
  registry.close()
})

test('a board keeps the sound of a few recordings, for a few minutes', () => {
  let now = 0
  const early = new VoiceEarly(() => now)
  const start = new Uint8Array(Buffer.from(webm(1), 'base64'))
  const drafts = [1, 2, 3, 4, 5].map((n) => `0190a0b0-0000-4000-8000-00000000000${n}`)

  for (const draft of drafts) expect(early.put(draft, 0, start)).toBe('kept')

  // The oldest went to make room; the newest is the one handed on.
  expect(early.put(drafts[0]!, 1, start)).toBe('order')
  expect(early.hear(null, 0)?.id).toBe(drafts[4])
  expect(early.put(drafts[1]!, 1, start)).toBe('kept')
  expect(early.hear(null, 0)?.id).toBe(drafts[1])
  now += early_kept_ms + 1
  expect(early.hear(null, 0)).toBeNull()
  expect(early.put(drafts[1]!, 2, start)).toBe('order')
})

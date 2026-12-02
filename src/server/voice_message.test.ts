// A recording is committed with its request, handed only to the member the request reached,
// kept across a restart, and let go when the request is answered.

import { expect, test } from 'bun:test'
import { voice_bytes_max, voice_length, voice_ref_valid } from '../shared/chat_voice'
import { chat_item } from '../shared/board_chat'
import { request_frame, request_line } from '../shared/request_stream'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardEvents } from './board_events'
import { BoardRegistry } from './board_registry'
import { voice_decode } from './crop_images'
import { whiteboard_route } from './http_whiteboard'
import { wake_frame } from './local_wake'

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
  expect([voice_length(0.4), voice_length(61), voice_length(119.6)]).toEqual([
    '0:01',
    '1:01',
    '2:00',
  ])
  registry.close()
})

import { expect, test } from 'bun:test'
import { crc32, deflateSync } from 'node:zlib'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { crop_bytes_max } from '../shared/chat_crop'
import { png_pixels_only } from '../shared/png'
import { request_frame, request_line } from '../shared/request_stream'
import { BoardRegistry } from './board_registry'
import { crop_decode } from './crop_images'
import { whiteboard_route } from './http_whiteboard'
import { wake_frame } from './local_wake'
import { BoardEvents } from './board_events'
import { envelope_decode, envelope_encode } from './storage'

const chunk = (type: string, payload: Buffer) => {
  const bytes = Buffer.alloc(12 + payload.length)
  bytes.writeUInt32BE(payload.length)
  bytes.write(type, 4, 4, 'ascii')
  payload.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

function fixture_png(edge: number, seed: number) {
  const raw = Buffer.alloc((3 * edge + 1) * edge)

  for (let i = 0; i < raw.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    raw[i] = i % (3 * edge + 1) ? seed >>> 24 : 0
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(edge)
  header.writeUInt32BE(edge, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')
}

function setup() {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const owner = 'crop-test',
    key = '1'.repeat(64)
  const link = registry.link(owner)

  if (link.kind !== 'created') throw Error('No test board')

  const session = link.session.id
  const token = registry.credential(key, session, owner)
  const binding = { session, owner, token }
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') throw Error('No test room')

  const visit = (action: string, body?: object, target = session, local = !body) => {
    const address = `http://localhost/api/whiteboard/${action}${action.includes('?') ? '&' : '?'}`
    const data = body ? JSON.stringify(body) : undefined
    const req = new Request(`${address}session=${target}`, {
      method: body ? 'POST' : 'GET',
      headers: data
        ? { 'content-type': 'application/json', 'content-length': `${data.length}` }
        : { authorization: `Bearer ${token}`, 'x-board-owner': owner, 'x-board-crops': '1' },
      body: data,
    })
    return whiteboard_route(req, registry, target, key, local)
  }
  const png = fixture_png(2, 1)
  const crop = { width: 2, height: 2, session, png }
  const body = {
    crop,
    kind: 'sketch_notify',
    include_sketch: false,
    request_id: '00000000-0000-7100-8000-000000000001',
  }
  return {
    registry,
    key,
    session,
    binding,
    body,
    visit,
    events: lookup.board.events,
    disk: env.disks.get(session)!,
  }
}

test('crop commit, replay, restart and cleanup share one write boundary', async () => {
  const { session, body, visit, events, disk, binding, registry } = setup()
  disk.write_fault_armed = true
  await expect(visit('event/crop', body)).rejects.toThrow()
  expect(disk.read('events.state')).toBeNull()
  const sent = await (await visit('event/crop', body)).json()
  expect(sent.crop).toMatchObject({ session, width: 2, height: 2 })
  const fetch = () => visit(`crop?event=${sent.id}`)
  expect((await fetch()).status).toBe(404)
  expect(await (await visit('event/crop', body)).json()).toEqual(sent)
  const changed = { ...body, crop: { ...body.crop, png: fixture_png(2, 2) } }
  expect((await visit('event/crop', changed)).status).toBe(409)
  const event = events.stream_next(new Set())!
  const frame = request_frame(session, binding.owner, event)
  const line = JSON.parse(request_line(frame, binding)!)
  expect(line.crop).toEqual(sent.crop)
  expect(line).not.toHaveProperty('sketch_hash')
  expect(frame.includes(body.crop.png)).toBe(false)
  expect(JSON.parse(wake_frame(session, event))).toMatchObject({ version: 2, crop: sent.crop })
  expect(Buffer.from(await (await fetch()).arrayBuffer()).toString('base64')).toBe(body.crop.png)
  const restored = BoardEvents.open(disk)
  expect(restored.crop_image(sent.id)?.bytes.toString('base64')).toBe(body.crop.png)
  expect(restored.ack(sent.id, 'received')).toMatchObject({ state: 'received' })
  disk.write_fault_armed = true
  expect(() => restored.ack(sent.id, 'updated')).toThrow()
  expect(BoardEvents.open(disk).crop_image(sent.id)).not.toBeNull()
  restored.ack(sent.id, 'updated')
  expect(BoardEvents.open(disk).crop_image(sent.id)).toBeNull()
  expect(Buffer.from(disk.read('events.state')!).includes(body.crop.png)).toBe(false)
  registry.close()
})

test('crop rejection and handoff never authorize another board, image or binding', async () => {
  const { body, registry, disk, session, visit, key } = setup()
  const other = registry.link('other')

  if (other.kind !== 'created') throw Error('No second board')

  for (const crop of [
    { ...body.crop, width: 1537 },
    { ...body.crop, height: 1 },
    { ...body.crop, session: other.session.id },
    { ...body.crop, png: body.crop.png.slice(0, -4) },
    { ...body.crop, extra: 1 },
  ]) {
    expect((await visit('event/crop', { ...body, crop })).status).toBe(400)
  }

  expect((await visit('event/v2', { ...body, text: 'Never strip the crop' })).status).toBe(400)
  expect((await visit('event/crop', { ...body, include_sketch: true })).status).toBe(400)
  expect(disk.read('events.state')).toBeNull()
  const sent = await (await visit('event/crop', body)).json()
  const poll = await (await visit('poll?protocol=4')).json()
  expect(poll.events[0].crop).toEqual(sent.crop)
  expect(JSON.stringify(poll).includes(body.crop.png)).toBe(false)
  const route = `crop?event=${sent.id}`
  expect((await visit(route, undefined, other.session.id)).status).toBe(403)
  expect((await visit(route, undefined, session, false)).status).toBe(403)
  const plan = registry.inspect_deliveries(key, session, 'new')!.public
  const attached = registry.attach(key, session, 'new', { ...plan, interrupt: plan.recovery })
  expect(attached).toBe('attached')
  expect((await visit(route)).status).toBe(403)
  registry.close()
})

test('a slow upload holds one slot and cannot cross a handoff back to the same owner', async () => {
  const { body, visit, registry, key, session, binding, disk } = setup()
  const first = visit('event/crop', body)
  const busy = visit('event/crop', body)

  for (const owner of ['replacement', binding.owner]) {
    const plan = registry.inspect_deliveries(key, session, owner)!.public
    const result = registry.attach(key, session, owner, { ...plan, interrupt: null })
    expect(result).toBe('attached')
  }

  expect((await first).status).toBe(403)
  expect((await busy).status).toBe(429)
  expect(disk.read('events.state')).toBeNull()
  expect((await visit('event/crop', body)).ok).toBe(true)
  registry.close()
})

test('two members, no recipient: only the first reader gets crop pixels', async () => {
  const { registry, session, key, events, visit, body } = setup()
  const add = registry.change_members(key, session, 'Second')

  if (typeof add === 'string' || !add.member) throw Error('fixture join')

  const member = add.member
  const token = registry.credential(key, session, member.id)
  const receipt = await visit('event/crop', body)
  expect(receipt.status).toBe(200)
  const sent = await receipt.json()
  expect(sent.claim).toBeUndefined()
  expect((await visit('event/crop', { ...body, target: member.id })).status).toBe(400)
  const route = `crop?event=${sent.id}`
  const fetch = () =>
    whiteboard_route(
      new Request(`http://localhost/api/whiteboard/${route}` + `&session=${session}`, {
        headers: {
          authorization: `Bearer ${token}`,
          'x-board-owner': member.id,
        },
      }),
      registry,
      session,
      key,
      true,
    )
  expect((await fetch()).status).toBe(404)
  expect(events.stream_next(new Set(), member)?.id).toBe(sent.id)
  expect(events.stream_next(new Set())).toBeNull()
  expect((await visit(route)).status).toBe(404)
  expect((await fetch()).status).toBe(200)
  expect((await (await visit('event/crop', body)).json()).id).toBe(sent.id)
  const revision = registry.membership_revision(key, session)
  registry.change_members(key, session, null, member.id, revision)
  expect((await fetch()).status).toBe(403)
  expect((await visit(route)).status).toBe(404)
  expect(events.outstanding()).toEqual([])
  registry.close()
})

test('damaged or missing pixels stop recovery without a words-only replay', async () => {
  const { body, visit, disk, registry } = setup()
  const { id } = await (await visit('event/crop', body)).json()
  const envelope = envelope_decode(disk.read('events.state')!, 'events')

  if (!envelope.ok) throw Error('Invalid fixture')

  const state = JSON.parse(Buffer.from(envelope.envelope.payload).toString())

  for (const crops of [{}, { [id]: fixture_png(2, 7) }]) {
    const payload = Buffer.from(JSON.stringify({ ...state, crops }))
    disk.write_atomic('events.state', envelope_encode({ kind: 'events', label: '-', payload }))
    expect(() => BoardEvents.read(disk)).toThrow('Missing or damaged crop image.')
  }

  registry.destroy()
})

test('crop byte quota rejects before commit and terminal cleanup returns capacity', async () => {
  const { body, visit, events, session, registry, disk } = setup()
  // Noise, so each picture is close to the most its bytes may be: three fill the quota.
  const crop = { width: 500, height: 500, png: fixture_png(500, 17), session }
  const post = (i: number) =>
    visit('event/crop', {
      ...body,
      crop,
      request_id: `00000000-0000-7100-8000-${String(i).padStart(12, '0')}`,
    })
  const ids = []

  for (let i = 0; i < 3; i++) ids.push((await (await post(i)).json()).id)

  const original = disk.read('events.state')!
  expect((await post(3)).status).toBe(409)
  expect(Buffer.compare(original, disk.read('events.state')!)).toBe(0)
  expect(events.stream_next(new Set())?.id).toBe(ids[0])
  events.ack(ids[0], 'received')
  events.ack(ids[0], 'updated')
  expect((await post(3)).ok).toBe(true)
  const over = { session, width: 520, height: 520, png: fixture_png(520, 1) }
  expect(Buffer.from(over.png, 'base64').length).toBeGreaterThan(crop_bytes_max)
  expect(crop_decode(over, session)).toBeNull()
  registry.close()
})

// WebKit's canvas encoder writes `sRGB` and `eXIf` before the pixels. The board refused every
// crop from an iPad for the `eXIf`; the page now sends the size and the pixels alone.
test('a crop as WebKit encodes it is accepted once only its pixels are sent', () => {
  const session = 'a'.repeat(16)
  const plain = Buffer.from(fixture_png(4, 7), 'base64')
  const extras = Buffer.concat([
    chunk('sRGB', Buffer.from([0])),
    chunk('eXIf', Buffer.from('4d4d002a00000008000000000000', 'hex')),
  ])
  const webkit = Buffer.concat([plain.subarray(0, 33), extras, plain.subarray(33)])
  const draft = (png: Uint8Array) => ({
    session,
    width: 4,
    height: 4,
    png: Buffer.from(png).toString('base64'),
  })
  expect(crop_decode(draft(plain), session)).not.toBeNull()
  expect(crop_decode(draft(webkit), session)).toBeNull()

  const pixels = png_pixels_only(webkit)
  expect(pixels).not.toBeNull()
  expect(Buffer.from(pixels!).equals(plain)).toBe(true)
  expect(crop_decode(draft(pixels!), session)?.ref.bytes).toBe(plain.length)

  // Not a PNG, cut short, or with bytes after its end: nothing is sent in its place.
  expect(png_pixels_only(webkit.subarray(1))).toBeNull()
  expect(png_pixels_only(webkit.subarray(0, webkit.length - 5))).toBeNull()
  expect(png_pixels_only(Buffer.concat([webkit, chunk('IDAT', Buffer.alloc(1))]))).toBeNull()
})

// A recording with the picture it is about: one request, both served to its agent, both kept
// across a restart, both gone when it is answered. A bad picture refuses the whole request.
test('a recording carries one picture beside it, as one request', async () => {
  const { session, body, visit, events, disk } = setup()
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 1)])
  const voice = { session, type: 'audio/webm', seconds: 2.5, audio: audio.toString('base64') }
  const both = { ...body, voice, text: 'this corner' }
  const torn = { ...both, crop: { ...body.crop, png: body.crop.png.slice(0, -8) } }
  expect((await visit('event/voice', torn)).status).toBe(400)
  expect((await visit('event/crop', both)).status).toBe(400)
  expect(disk.read('events.state')).toBeNull()

  const sent = await (await visit('event/voice', both)).json()
  expect(sent.voice).toMatchObject({ session, seconds: 2.5, bytes: 68 })
  expect(sent.crop).toMatchObject({ session, width: 2, height: 2 })
  expect(sent.text).toBe('this corner')
  expect(sent.sketch_hash).toBe(sent.voice.sha256.slice(0, 16))
  expect(await (await visit('event/voice', both)).json()).toEqual(sent)
  events.stream_next(new Set())
  const picture = await visit(`crop?event=${sent.id}`)
  expect(Buffer.from(await picture.arrayBuffer()).toString('base64')).toBe(body.crop.png)
  const said = await visit(`voice?event=${sent.id}`)
  expect(Buffer.from(await said.arrayBuffer())).toEqual(audio)

  const restored = BoardEvents.open(disk)
  expect(restored.crop_image(sent.id)?.bytes.toString('base64')).toBe(body.crop.png)
  expect(restored.voice_audio(sent.id)?.bytes).toEqual(audio)
  restored.ack(sent.id, 'received')
  restored.ack(sent.id, 'updated', 'Seen and heard.')
  const kept = Buffer.from(disk.read('events.state')!)
  expect(kept.includes(body.crop.png) || kept.includes(voice.audio)).toBe(false)
  expect(BoardEvents.open(disk).crop_image(sent.id)).toBeNull()
})

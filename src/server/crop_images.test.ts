import { expect, test } from 'bun:test'
import { crc32, deflateSync } from 'node:zlib'
import { createTLSchema } from '@tldraw/tlschema'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { crop_bytes_max, pictures_base64_max } from '../shared/chat_crop'
import { document_hash } from '../shared/document_hash'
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
        : {
            authorization: `Bearer ${token}`,
            'x-board-owner': owner,
            'x-board-crops': '1',
            'x-board-pictures': '1',
          },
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

const sha256 = (png: string) =>
  new Bun.CryptoHasher('sha256').update(Buffer.from(png, 'base64')).digest('hex')

// The journal as it is on disk, and the same journal with its kept pictures changed.
function journal_with(disk: { read(name: 'events.state'): Uint8Array | null }) {
  const envelope = envelope_decode(disk.read('events.state')!, 'events')

  if (!envelope.ok) throw Error('Invalid fixture')

  const state = JSON.parse(Buffer.from(envelope.envelope.payload).toString())
  const encoded = (crops: Record<string, string>) =>
    envelope_encode({
      kind: 'events',
      label: '-',
      payload: Buffer.from(JSON.stringify({ ...state, crops })),
    })
  return { crops: state.crops as Record<string, string>, encoded }
}

test('a message with too many, torn or foreign pictures is refused whole', async () => {
  const { body, visit, disk, session, registry } = setup()
  const other = registry.link('other')

  if (other.kind !== 'created') throw Error('No second board')

  const picture = (seed: number) => ({ session, width: 2, height: 2, png: fixture_png(2, seed) })
  const { crop: _, ...bare } = body

  for (const refused of [
    { ...bare, crops: [picture(2)] },
    { ...body, crops: [] },
    { ...body, crops: picture(2) },
    { ...body, crops: Array.from({ length: 10 }, (_, index) => picture(index + 2)) },
    { ...body, crops: [picture(2), { ...picture(3), png: picture(3).png.slice(0, -4) }] },
    { ...body, crops: [{ ...picture(2), session: other.session.id }] },
    { ...body, crops: [{ ...picture(2), extra: 1 }] },
    { ...body, crops: [null] },
  ]) {
    expect((await visit('event/crop', refused)).status).toBe(400)
  }

  expect((await visit('event/v2', { ...body, crops: [picture(2)] })).status).toBe(400)
  expect(disk.read('events.state')).toBeNull()
  const full = { ...body, crops: [picture(2), picture(3), picture(4)] }
  const sent = await (await visit('event/crop', full)).json()
  expect(sent.crops.map((c: { sha256: string }) => c.sha256)).toEqual(
    full.crops.map((c) => sha256(c.png)),
  )
  registry.close()
})

// Three pictures on one message: one request, each picture served whole to the agent that
// has it, by its place, all kept across a restart and all gone when the request ends.
test('several pictures go as one request and are fetched by their place', async () => {
  const { session, body, visit, events, disk, binding, registry } = setup()
  const pngs = [body.crop.png, fixture_png(3, 2), fixture_png(4, 3)]
  const crops = [
    { session, width: 3, height: 3, png: pngs[1]! },
    { session, width: 4, height: 4, png: pngs[2]! },
  ]
  const several = { ...body, crops, text: 'compare these' }
  const sent = await (await visit('event/crop', several)).json()
  expect([sent.crop, ...sent.crops].map((c) => c.sha256)).toEqual(pngs.map(sha256))
  expect(await (await visit('event/crop', several)).json()).toEqual(sent)
  expect((await visit('event/crop', { ...several, crops: [...crops].reverse() })).status).toBe(409)
  expect((await visit('event/crop', { ...several, crops: undefined })).status).toBe(409)
  const fetch = (place: string) => visit(`crop?event=${sent.id}${place}`)
  expect((await fetch('&picture=2')).status).toBe(404)
  const chat = await (await visit('chat')).json()
  expect(chat.items[0]).toMatchObject({ cropped: true, pictures_count: 3 })

  const event = events.stream_next(new Set())!
  const frame = request_frame(session, binding.owner, event)
  const line = JSON.parse(request_line(frame, binding)!)
  expect(line).toMatchObject({ crop: sent.crop, crops: sent.crops, pictures_count: 3 })
  expect(pngs.some((png) => frame.includes(png))).toBe(false)
  expect(JSON.parse(wake_frame(session, event))).toMatchObject({ version: 2, crops: sent.crops })
  const poll = await (await visit('poll?protocol=4')).json()
  expect(poll.events[0].crops).toEqual(sent.crops)

  for (const [index, place] of ['', '&picture=2', '&picture=3'].entries()) {
    const reply = await fetch(place)
    expect(reply.headers.get('x-crop-sha256')).toBe(sha256(pngs[index]!))
    expect(reply.headers.get('x-crop-count')).toBe('3')
    expect(Buffer.from(await reply.arrayBuffer()).toString('base64')).toBe(pngs[index]!)
  }

  expect((await fetch('&picture=1')).headers.get('x-crop-sha256')).toBe(sha256(pngs[0]!))
  expect((await fetch('&picture=4')).status).toBe(404)
  expect((await fetch('&picture=10')).status).toBe(404)

  for (const place of ['0', '11', '02', '010', '100', '2x', '']) {
    expect((await fetch(`&picture=${place}`)).status).toBe(400)
  }

  const restored = BoardEvents.open(disk)
  const places = [1, 2, 3]
  expect(
    places.map((place) => restored.crop_image(sent.id, 'initial', place)?.bytes.toString('base64')),
  ).toEqual(pngs)
  expect(restored.crop_image(sent.id, 'initial', 4)).toBeNull()
  restored.ack(sent.id, 'received')
  restored.ack(sent.id, 'updated', 'Seen.')
  const kept = Buffer.from(disk.read('events.state')!)
  expect(pngs.some((png) => kept.includes(png))).toBe(false)
  const ended = BoardEvents.open(disk)
  expect(places.map((place) => ended.crop_image(sent.id, 'initial', place))).toEqual([
    null,
    null,
    null,
  ])
  registry.close()
})

test('a host that knows of one picture is never handed the first of several', async () => {
  const { body, visit, session, registry, key, binding } = setup()
  const crops = [{ session, width: 3, height: 3, png: fixture_png(3, 2) }]
  const old_host = () =>
    whiteboard_route(
      new Request(`http://localhost/api/whiteboard/poll?protocol=4&session=${session}`, {
        headers: {
          authorization: `Bearer ${binding.token}`,
          'x-board-owner': binding.owner,
          'x-board-crops': '1',
        },
      }),
      registry,
      session,
      key,
      true,
    )
  await visit('event/crop', body)
  expect((await old_host()).status).toBe(200)
  const request_id = '00000000-0000-7100-8000-000000000002'
  expect((await visit('event/crop', { ...body, crops, request_id })).status).toBe(200)
  const refused = await old_host()
  expect(refused.status).toBe(409)
  expect((await refused.json()).code).toBe('upgrade_required')
  expect((await (await visit('poll?protocol=4')).json()).events).toHaveLength(2)
  registry.close()
})

test('a journal missing one of several pictures, or with two swapped, is refused', async () => {
  const { body, visit, disk, session, registry } = setup()
  const crops = [
    { session, width: 3, height: 3, png: fixture_png(3, 2) },
    { session, width: 4, height: 4, png: fixture_png(4, 3) },
  ]
  const { id } = await (await visit('event/crop', { ...body, crops })).json()
  const journal = journal_with(disk)
  expect(Object.keys(journal.crops).sort()).toEqual([id, `${id}:picture:2`, `${id}:picture:3`])
  const { [`${id}:picture:3`]: third, ...two } = journal.crops
  const swapped = { ...two, [`${id}:picture:2`]: third!, [`${id}:picture:3`]: crops[0]!.png }

  for (const damaged of [two, swapped, { ...two, [`${id}:picture:3`]: fixture_png(4, 9) }]) {
    disk.write_atomic('events.state', journal.encoded(damaged))
    expect(() => BoardEvents.read(disk)).toThrow('Missing or damaged crop image.')
  }

  const extra = { ...journal.crops, [`${id}:picture:4`]: fixture_png(2, 9) }
  disk.write_atomic('events.state', journal.encoded(extra))
  expect(() => BoardEvents.read(disk)).toThrow('Unexpected crop data in journal.')
  disk.write_atomic('events.state', journal.encoded(journal.crops))
  expect(BoardEvents.read(disk).crop_image(id, 'initial', 3)).toBeNull()
  registry.destroy()
})

// A message at its fullest. Places run to two digits: the tenth has its own key and is the
// one served for it, never the first's, and an eleventh picture refuses the whole message.
test('ten pictures go as one request, and an eleventh is refused with nothing kept', async () => {
  const { session, body, visit, events, disk, registry } = setup()
  const picture = (seed: number) => ({ session, width: 2, height: 2, png: fixture_png(2, seed) })
  const crops = Array.from({ length: 10 }, (_, index) => picture(index + 2))
  expect((await visit('event/crop', { ...body, crops })).status).toBe(400)
  expect(disk.read('events.state')).toBeNull()
  expect(events.stream_next(new Set())).toBeNull()

  const ten = { ...body, crops: crops.slice(0, 9) }
  const pngs = [body.crop.png, ...ten.crops.map((crop) => crop.png)]
  expect(new Set(pngs).size).toBe(10)
  const sent = await (await visit('event/crop', ten)).json()
  expect([sent.crop, ...sent.crops].map((c) => c.sha256)).toEqual(pngs.map(sha256))
  const later = Array.from({ length: 9 }, (_, index) => `${sent.id}:picture:${index + 2}`)
  expect(Object.keys(journal_with(disk).crops)).toEqual([sent.id, ...later])
  expect((await (await visit('chat')).json()).items[0]).toMatchObject({ pictures_count: 10 })
  events.stream_next(new Set())

  for (const [index, png] of pngs.entries()) {
    const reply = await visit(`crop?event=${sent.id}&picture=${index + 1}`)
    expect(reply.headers.get('x-crop-count')).toBe('10')
    expect(Buffer.from(await reply.arrayBuffer()).toString('base64')).toBe(png)
  }

  expect((await visit(`crop?event=${sent.id}&picture=11`)).status).toBe(400)
  const restored = BoardEvents.open(disk)
  expect(restored.crop_image(sent.id, 'initial', 10)?.bytes.toString('base64')).toBe(pngs[9]!)
  expect(restored.crop_image(sent.id, 'initial', 2)?.bytes.toString('base64')).toBe(pngs[1]!)
  restored.ack(sent.id, 'received')
  restored.ack(sent.id, 'updated', 'Seen.')
  expect(journal_with(disk).crops).toBeUndefined()
  registry.close()
})

// Noise, so each picture is close to the most its bytes may be. A message's pictures share
// room for two of them; with a recording that is the whole of what may wait at once.
test('the pictures of one message are bounded together, both sides of the limit', async () => {
  const { body, visit, disk, session, registry, events } = setup()
  const large = (seed: number) => ({
    session,
    width: 500,
    height: 500,
    png: fixture_png(500, seed),
  })
  const small = { session, width: 2, height: 2, png: fixture_png(2, 5) }
  const [first, second] = [large(17), large(18)]
  expect(first.png.length + second.png.length).toBeLessThanOrEqual(pictures_base64_max)
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 1)])
  const voice = { session, type: 'audio/webm', seconds: 2.5, audio: audio.toString('base64') }
  const three = { ...body, crop: first, crops: [second, large(19)] }

  // Without a recording the body itself is too long to be read; with one, it is read and
  // the pictures are counted.
  for (const [action, sent, code] of [
    ['event/crop', three, 'too_large'],
    ['event/voice', { ...three, voice }, 'pictures_too_large'],
  ] as const) {
    const over = await visit(action, sent)
    expect(over.status).toBe(413)
    expect((await over.json()).code).toBe(code)
  }

  expect(disk.read('events.state')).toBeNull()
  const whole = { ...body, voice, crop: first, crops: [second, small] }
  const sent = await (await visit('event/voice', whole)).json()
  expect(sent.crops).toHaveLength(2)
  const waiting = (n: number) =>
    visit('event/crop', {
      ...body,
      crop: large(18 + n),
      request_id: `00000000-0000-7100-8000-00000000000${n}`,
    })
  expect((await waiting(2)).status).toBe(200)
  const before = disk.read('events.state')!
  const full = await waiting(3)
  expect(full.status).toBe(409)
  expect((await full.json()).code).toBe('crop_full')
  expect(Buffer.compare(before, disk.read('events.state')!)).toBe(0)
  events.stream_next(new Set())
  const beside = await visit(`crop?event=${sent.id}&picture=2`)
  expect(Buffer.from(await beside.arrayBuffer()).toString('base64')).toBe(second.png)
  const restored = BoardEvents.open(disk)
  expect(restored.voice_audio(sent.id)?.bytes).toEqual(audio)
  expect(restored.crop_image(sent.id, 'initial', 1)?.bytes.toString('base64')).toBe(first.png)
  expect(restored.crop_image(sent.id, 'initial', 3)?.bytes.toString('base64')).toBe(small.png)
  registry.close()
})

test('a handoff lets go of every picture of the request it interrupts', async () => {
  const { body, visit, disk, session, registry, key, events } = setup()
  const pngs = [body.crop.png, fixture_png(3, 2), fixture_png(4, 3)]
  const crops = [
    { session, width: 3, height: 3, png: pngs[1]! },
    { session, width: 4, height: 4, png: pngs[2]! },
  ]
  const sent = await (await visit('event/crop', { ...body, crops })).json()
  await visit('poll?protocol=4')
  expect((await visit(`crop?event=${sent.id}&picture=3`)).status).toBe(200)
  const plan = registry.inspect_deliveries(key, session, 'new')!.public
  expect(registry.attach(key, session, 'new', { ...plan, interrupt: plan.recovery })).toBe(
    'attached',
  )
  expect([1, 2, 3].map((place) => events.crop_image(sent.id, 'initial', place))).toEqual([
    null,
    null,
    null,
  ])
  const words = { kind: 'sketch_notify', include_sketch: false, text: 'next' }
  const request_id = '00000000-0000-7100-8000-000000000002'
  expect((await visit('event/v2', { ...words, request_id })).status).toBe(200)
  const kept = Buffer.from(disk.read('events.state')!)
  expect(pngs.some((png) => kept.includes(png))).toBe(false)
  expect(() => BoardEvents.read(disk)).not.toThrow()
  registry.close()
})

test('event/crop accepts a selection alongside one ghost-ink crop and rejects extras', async () => {
  const { body, visit, disk, session, registry } = setup()
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') throw Error('No test room')

  const socket = { readyState: 1, send: () => {}, close: () => {} }
  const send = (message: object) =>
    lookup.board.session_message('ipad-test', socket as never, JSON.stringify(message))
  lookup.board.session_open('ipad-test', 'draw', socket as never)
  send({
    type: 'connect',
    connectRequestId: 'connect',
    lastServerClock: 0,
    protocolVersion: 8,
    schema: createTLSchema().serialize(),
  })
  const shape = {
    id: 'shape:card',
    typeName: 'shape',
    type: 'draw',
    x: 10,
    y: 20,
    rotation: 0,
    index: 'a1',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    props: {
      color: 'black',
      fill: 'none',
      dash: 'draw',
      size: 'm',
      segments: [{ type: 'straight', path: 'AAAAAAAAAAA=' }],
      isComplete: true,
      isClosed: false,
      isPen: true,
      scale: 1,
      scaleX: 1,
      scaleY: 1,
    },
    meta: {},
  }
  send({ type: 'push', clientClock: 1, diff: { [shape.id]: ['put', shape] } })
  const selection = { session, ids: [shape.id], hash: document_hash([shape]) }
  const both = {
    ...body,
    text: 'Comments on shapes:\n1. [shape:card] Make this greener',
    selection,
  }
  const extra = { ...both, crops: [{ session, width: 2, height: 2, png: body.crop.png }] }
  expect((await visit('event/crop', extra)).status).toBe(400)

  const sent = await (await visit('event/crop', both)).json()
  expect(sent.selection).toEqual(selection)
  expect(sent.crop).toMatchObject({ session, width: 2, height: 2 })
  expect(sent.sketch_hash).toBe(selection.hash)
  expect(await (await visit('event/crop', both)).json()).toEqual(sent)

  const polled = await (await visit('poll?protocol=4')).json()
  expect(polled.events).toHaveLength(1)
  expect(polled.events[0].selected_shapes).toEqual([shape])
  expect(polled.events[0].crop).toMatchObject({ session, width: 2, height: 2 })
  const fetched = await visit(`crop?event=${sent.id}`)
  expect(Buffer.from(await fetched.arrayBuffer()).toString('base64')).toBe(body.crop.png)
  expect(BoardEvents.open(disk).crop_image(sent.id, 'initial', 1)?.bytes.toString('base64')).toBe(
    body.crop.png,
  )
  registry.close()
})

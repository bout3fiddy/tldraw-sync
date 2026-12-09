// A video on the canvas: the board keeps it as it keeps a video sent in the chat, reads its
// picture size from its movie header, puts its record on the canvas, and serves it in parts to
// a page that plays it, only while a shape shows it.

import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { canvas_video_asset_id, mp4_picture_size } from '../shared/canvas_video'
import { video_unsent_ms_max } from '../shared/chat_video'
import { whiteboard_protocol } from '../shared/whiteboard'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { byte_range, canvas_video_get_route } from './http_canvas_video'
import { whiteboard_route } from './http_whiteboard'

const key = '1'.repeat(64)
const owner = 'canvas-video'
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function box(type: string, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + body.length)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}

// A track header, version 0, of a track this wide and tall, turned a quarter or not.
function tkhd(width: number, height: number, turned = false): Buffer {
  const body = Buffer.alloc(84)
  const matrix = turned
    ? [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000]
    : [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]
  matrix.forEach((value, n) => body.writeInt32BE(value, 40 + 4 * n))
  body.writeUInt32BE(width * 65536, 76)
  body.writeUInt32BE(height * 65536, 80)
  return box('tkhd', body)
}

// An MP4 with a sound track first and a picture track after it, its movie after its media as a
// camera writes it.
const mp4 = (width = 1920, height = 1080, turned = false, seed = 7) =>
  Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isomiso2', 'latin1')),
    box('mdat', Buffer.alloc(4096, seed)),
    box(
      'moov',
      box('mvhd', Buffer.alloc(100)),
      box('trak', tkhd(0, 0)),
      box('trak', box('edts', Buffer.alloc(16)), tkhd(width, height, turned)),
    ),
  ])

const size_of = (bytes: Buffer) =>
  mp4_picture_size(async (from, length) => bytes.subarray(from, from + length), bytes.length)

test('a video’s picture size is read from its movie header, turned as it says', async () => {
  expect(await size_of(mp4())).toEqual({ width: 1920, height: 1080 })
  expect(await size_of(mp4(1920, 1080, true))).toEqual({ width: 1080, height: 1920 })

  // No movie, a movie with no picture, or a box that runs past the file: no size.
  const ftyp = box('ftyp', Buffer.from('isom\0\0\0\0', 'latin1'))
  expect(await size_of(Buffer.concat([ftyp, box('mdat', Buffer.alloc(64))]))).toBeNull()
  const silent = box('moov', box('trak', tkhd(0, 0)))
  expect(await size_of(Buffer.concat([ftyp, silent]))).toBeNull()
  const cut = mp4().subarray(0, mp4().length - 10)
  expect(await size_of(cut)).toBeNull()
})

test('a page asks for a video in parts, as RFC 9110 reads a Range', () => {
  expect(byte_range(null, 100)).toBe('whole')
  expect(byte_range('bytes=0-1', 100)).toEqual({ first: 0, last: 1 })
  expect(byte_range('bytes=10-', 100)).toEqual({ first: 10, last: 99 })
  expect(byte_range('bytes=90-500', 100)).toEqual({ first: 90, last: 99 })
  expect(byte_range('bytes=-30', 100)).toEqual({ first: 70, last: 99 })
  expect(byte_range('bytes=-300', 100)).toEqual({ first: 0, last: 99 })
  expect(byte_range('bytes=100-', 100)).toBe('unsatisfiable')
  expect(byte_range('bytes=-0', 100)).toBe('unsatisfiable')
  expect(byte_range('bytes=5-2', 100)).toBe('whole')
  expect(byte_range('bytes=0-1,5-6', 100)).toBe('whole')
  expect(byte_range('lines=0-1', 100)).toBe('whole')
})

function request(action: string, token: string, value?: object) {
  const body = value && JSON.stringify(value)
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: body ? 'POST' : 'GET',
    body,
    headers: {
      authorization: `Bearer ${token}`,
      'x-board-owner': owner,
      ...(body && { 'content-type': 'application/json', 'content-length': `${body.length}` }),
    },
  })
}

async function linked() {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  let registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = request('link', key, { owner, protocol: whiteboard_protocol })
  const binding = await (await whiteboard_route(link, registry, 'default', key, true)).json()
  const session = String(binding.session)
  const answer = async (response: Response) => ({
    status: response.status,
    body: (await response.json()) as Record<string, any>,
  })
  const run = async (action: string, value?: object) => {
    const asked = request(`${action}?session=${session}`, String(binding.token), value)
    return answer(await whiteboard_route(asked, registry, session, key, true))
  }
  // The file itself, as the CLI sends it.
  const send = async (bytes: Uint8Array, type = 'video/mp4') => {
    const headers = { 'content-type': type, 'content-length': String(bytes.length) }
    const address = `http://127.0.0.1/api/whiteboard/video?session=${session}`
    const body = new Blob([new Uint8Array(bytes)])
    const sent = new Request(address, { method: 'POST', headers, body })
    return answer(await whiteboard_route(sent, registry, session, key, true))
  }
  const board = () => {
    const lookup = registry.board(session)

    if (lookup.kind !== 'board') throw new Error(lookup.kind)

    return lookup.board
  }
  const fetched = (hash: string, range?: string) => {
    const address = `http://127.0.0.1/api/video?session=${session}&hash=${hash}`
    const asked = new Request(address, { headers: range ? { range } : {} })
    return canvas_video_get_route(board(), asked, new URL(address))
  }
  const restart = () => {
    registry.close()
    registry = BoardRegistry.open(env)
  }
  const days = (count: number) => {
    const until = time.now_ms() + count * video_unsent_ms_max
    while (time.run_next(until));
  }
  return { run, send, board, fetched, restart, days, session, close: () => registry.close() }
}

const video_shape = (asset_id: string, id = 'shape:new-video') => ({
  id,
  type: 'video',
  x: 0,
  y: 0,
  props: { assetId: asset_id, w: 960, h: 540, url: '', autoplay: false, playing: false },
})
const edit = (adds: object[], request_id: string, base_sequence = 1, deletes: object[] = []) => {
  return { request_id, base_sequence, adds, updates: [], deletes }
}

test('an agent shows a video; a page plays it in parts while a shape shows it', async () => {
  const { run, send, board, fetched, restart, close } = await linked()
  const bytes = mp4()
  const hash = sha(bytes)
  const asset_id = canvas_video_asset_id(hash)

  // Kept, but not yet shown: no shape may name it, and no page is sent it.
  const kept = await send(bytes)
  expect(kept).toMatchObject({ status: 200, body: { video: { type: 'video/mp4', sha256: hash } } })
  const early = await run('native/edit', edit([video_shape(asset_id)], 'too_early'))
  expect(early.status).toBe(400)
  expect(early.body.errors[0]).toContain('a video names one this board keeps')
  expect((await fetched(hash)).status).toBe(404)

  const shown = await run('video/show', { video: kept.body.video })
  expect(shown).toMatchObject({ status: 200, body: { width: 1920, height: 1080, asset_id } })
  expect(board().video_shown(hash)).toMatchObject({ sha256: hash, bytes: bytes.length })

  // A shape names it, and never a link besides.
  const linked_props = { ...video_shape(asset_id).props, url: 'https://x.test/v.mp4' }
  const link = { ...video_shape(asset_id), props: linked_props }
  expect((await run('native/edit', edit([link], 'video_link'))).status).toBe(400)
  const placed = await run('native/edit', edit([video_shape(asset_id)], 'place_video'))
  expect(placed).toMatchObject({ status: 200, body: { result: 'written' } })

  // A page asks for the first bytes, then the rest, as Safari does.
  const first = await fetched(hash, 'bytes=0-1')
  expect(first.status).toBe(206)
  expect(first.headers.get('content-range')).toBe(`bytes 0-1/${bytes.length}`)
  expect(first.headers.get('content-type')).toBe('video/mp4')
  expect(Buffer.from(await first.arrayBuffer())).toEqual(bytes.subarray(0, 2))
  const rest = await fetched(hash, 'bytes=2-')
  expect(Buffer.from(await rest.arrayBuffer())).toEqual(bytes.subarray(2))
  const whole = await fetched(hash)
  expect(whole.status).toBe(200)
  expect(whole.headers.get('accept-ranges')).toBe('bytes')
  expect((await fetched(hash, `bytes=${bytes.length}-`)).status).toBe(416)

  // It is there after a restart, record and file.
  restart()
  expect(board().video_shown(hash)).not.toBeNull()
  expect(board().shapes()).toMatchObject([{ type: 'video', props: { assetId: asset_id } }])
  expect((await fetched(hash, 'bytes=0-1')).status).toBe(206)
  close()
})

test('a video the canvas shows stays past its day; one shown nowhere goes', async () => {
  const { run, send, board, days, restart, close } = await linked()
  const placed_bytes = mp4(1280, 720, false, 1)
  const loose_bytes = mp4(1280, 720, false, 2)
  const placed = (await send(placed_bytes)).body.video
  const loose = (await send(loose_bytes)).body.video
  expect((await run('video/show', { video: placed })).status).toBe(200)
  expect((await run('video/show', { video: loose })).status).toBe(200)
  const shape = video_shape(canvas_video_asset_id(placed.sha256))
  expect((await run('native/edit', edit([shape], 'place_one'))).status).toBe(200)

  days(2)
  board().videos.sweep()
  restart()
  expect(board().video_shown(placed.sha256)).not.toBeNull()
  expect(board().video_shown(loose.sha256)).toBeNull()
  expect(board().videos.kept_named(loose.sha256)).toBeNull()
  close()
})

test('the canvas plays MP4 and MOV, not WebM', async () => {
  const { run, send, close } = await linked()
  const webm = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 5)])
  const kept = await send(webm, 'video/webm')
  expect(kept.status).toBe(200)
  const refused = await run('video/show', { video: kept.body.video })
  expect(refused).toMatchObject({ status: 415, body: { code: 'not_playable' } })
  const absent = { type: 'video/mp4', bytes: 10, sha256: 'c'.repeat(64) }
  expect((await run('video/show', { video: absent })).status).toBe(404)
  close()
})

test('a video sent in the chat and placed on the canvas stays when its request ends', async () => {
  const { run, send, board, session, close } = await linked()
  const kept = (await send(mp4(640, 360, false, 3))).body.video
  const request_id = '00000000-0000-7100-8000-000000000001'
  const video = { session, ...kept }
  const message = { kind: 'sketch_notify', include_sketch: false, request_id, video }
  const sent = await run('event/v2', message)
  expect(sent.status).toBe(200)
  expect((await run('video/show', { video: kept })).status).toBe(200)
  const shape = video_shape(canvas_video_asset_id(kept.sha256))
  expect((await run('native/edit', edit([shape], 'place_sent'))).status).toBe(200)

  expect(board().event_stop(String(sent.body.id))).toMatchObject({ stopped: true })
  expect(board().video_shown(kept.sha256)).not.toBeNull()
  close()
})

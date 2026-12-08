// A video is sent ahead of its message as the file itself, kept under its hash only when it
// arrives whole in a known container, named by a message, handed only to the member that
// message reached, and let go when the request ends or when no message came for it in a day.

import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chat_item, chat_item_valid } from '../shared/board_chat'
import {
  video_bytes_max,
  video_container,
  video_ref_valid,
  video_unsent_ms_max,
  videos_bytes_max,
  type VideoRef,
} from '../shared/chat_video'
import { request_frame, request_line } from '../shared/request_stream'
import { event_request_complete } from '../shared/whiteboard'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'
import { wake_frame } from './local_wake'
import { disk_open, session_storage } from './storage'

// The first bytes of each container, then picture the board never looks at.
const iso = (brand: string, seed: number, length = 4096) =>
  Buffer.concat([Buffer.from(`\0\0\0\x18ftyp${brand}`, 'latin1'), Buffer.alloc(length, seed)])
const mp4 = (seed: number, length?: number) => iso('isom', seed, length)
const mov = iso('qt  ', 3)
const webm = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 5)])
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const request_id = (n: number) => `00000000-0000-7100-8000-${String(n).padStart(12, '0')}`

function setup() {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const key = '1'.repeat(64)
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const owner = 'video-test'
  const link = registry.link(owner)

  if (link.kind !== 'created') throw Error('No test board')

  const session = link.session.id
  const token = registry.credential(key, session, owner)
  const room = () => {
    const lookup = registry.board(session)

    if (lookup.kind !== 'board') throw Error('No test room')

    return lookup.board
  }
  room()
  const address = (action: string) =>
    `http://localhost/api/whiteboard/${action}${action.includes('?') ? '&' : '?'}session=${session}`
  const send = (body: object, action = 'event/v2') => {
    const data = JSON.stringify(body)
    const headers = { 'content-type': 'application/json', 'content-length': `${data.length}` }
    const req = new Request(address(action), { method: 'POST', headers, body: data })
    return whiteboard_route(req, registry, session, key, false)
  }
  const film = (sent: Uint8Array | ReadableStream, type = 'video/mp4', length?: number) => {
    const size = length ?? (sent as Uint8Array).byteLength
    const headers = { 'content-type': type, 'content-length': String(size) }
    const body = sent instanceof ReadableStream ? sent : new Blob([new Uint8Array(sent)])
    const req = new Request(address('video'), { method: 'POST', headers, body })
    return whiteboard_route(req, registry, session, key, false)
  }
  const hosted = (event: string, as = { owner, token }) => {
    const headers = { authorization: `Bearer ${as.token}`, 'x-board-owner': as.owner }
    const req = new Request(address(`video?event=${event}`), { headers })
    return whiteboard_route(req, registry, session, key, true)
  }
  const disk = env.disks.get(session)!
  const days = (count: number) => {
    const until = time.now_ms() + count * video_unsent_ms_max
    while (time.run_next(until));
  }
  return { registry, session, key, owner, token, room, send, film, hosted, disk, days, env }
}

const message = (video: VideoRef, n = 1, text?: string) => ({
  kind: 'sketch_notify',
  include_sketch: false,
  request_id: request_id(n),
  video,
  ...(text && { text }),
})

test('a video arrives whole, is named by its hash, and is told by its first bytes', async () => {
  const { session, film, disk, registry } = setup()

  for (const [bytes, type] of [
    [mp4(1), 'video/mp4'],
    [mov, 'video/quicktime'],
    [webm, 'video/webm'],
  ] as const) {
    const kept = await film(bytes, 'video/quicktime')
    expect(kept.status).toBe(200)
    const answer = await kept.json()
    expect(answer).toEqual({
      status: 'success',
      code: 'video_kept',
      session,
      video: { type, bytes: bytes.length, sha256: sha(bytes) },
    })
    expect(video_container(new Uint8Array(bytes))).toBe(type)
  }

  // Not a video, or not a size a video may be: refused, and nothing is left behind.
  const refused = [
    [await film(Buffer.from('not a video, only words and words'), 'video/mp4'), 415],
    [await film(mp4(1), 'image/png'), 415],
    [await film(new Uint8Array(0)), 411],
    [await film(mp4(1), 'video/mp4', video_bytes_max + 1), 413],
  ] as const

  for (const [response, status] of refused) expect(response.status).toBe(status)

  expect(disk.video_files().map((file) => file.name).sort()).toEqual(
    [sha(mp4(1)), sha(mov), sha(webm)].sort(),
  )
  registry.close()
})

test('a video that runs past its length, or stops short, is not kept', async () => {
  const { film, disk, registry } = setup()
  const bytes = mp4(2)
  const longer = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.enqueue(bytes)
      controller.close()
    },
  })
  expect((await film(longer, 'video/mp4', bytes.length)).status).toBe(400)
  const shorter = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 100))
      controller.error(Error('the sender went away'))
    },
  })
  expect((await film(shorter, 'video/mp4', bytes.length)).status).toBe(400)
  expect(disk.video_files()).toEqual([])
  registry.close()
})

test('a message names a kept video; only its agent may have it, until it is answered', async () => {
  const { session, film, send, hosted, room, disk, registry, key, owner } = setup()
  const bytes = mp4(4)
  const { video: kept } = await (await film(bytes)).json()
  const video = { session, ...kept, seconds: 2.5 }
  expect(video_ref_valid(video, session)).toBe(true)

  // A video the board does not hold, or holds otherwise, is refused: nothing is queued.
  const other = { ...video, sha256: sha(mp4(5)), bytes: mp4(5).length }
  expect((await send(message(other, 7))).status).toBe(409)
  expect((await send(message({ ...video, type: 'video/webm' }, 8))).status).toBe(409)
  expect((await send(message({ ...video, session: 'aaaaaaaaaaaaaaab' }, 9))).status).toBe(400)
  expect((await send({ ...message(video, 10), include_sketch: true })).status).toBe(400)

  const receipt = await send(message(video, 1, 'what goes wrong here?'))
  expect(receipt.status).toBe(200)
  const sent = await receipt.json()
  expect(sent.video).toEqual(video)
  expect(sent.sketch_hash).toBe(video.sha256.slice(0, 16))
  expect(await (await send(message(video, 1, 'what goes wrong here?'))).json()).toEqual(sent)
  expect((await send(message({ ...video, seconds: 3 }, 1, 'what goes wrong here?'))).status).toBe(
    409,
  )

  // Not yet delivered, it is nobody's. Delivered, it is its member's, and only theirs.
  expect((await hosted(sent.id)).status).toBe(404)
  const event = room().events.stream_next(new Set())!
  expect(event.id).toBe(sent.id)
  const binding = { session, owner, token: registry.credential(key, session, owner) }
  const frame = request_frame(session, owner, event)
  expect(JSON.parse(request_line(frame, binding)!).video).toEqual(video)
  expect(JSON.parse(wake_frame(session, event))).toMatchObject({ version: 2, video })
  expect(chat_item(event)).toMatchObject({ filmed: true, filmed_seconds: 2.5 })
  const served = await hosted(sent.id)
  expect(served.status).toBe(200)
  expect(served.headers.get('content-type')).toBe('video/mp4')
  expect(served.headers.get('content-length')).toBe(String(bytes.length))
  expect(served.headers.get('x-video-sha256')).toBe(video.sha256)
  expect(served.headers.get('cache-control')).toBe('no-store')
  expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true)

  const add = registry.change_members(key, session, 'Second')

  if (typeof add === 'string' || !add.member) throw Error('fixture join')

  const second = { owner: add.member.id, token: registry.credential(key, session, add.member.id) }
  expect((await hosted(sent.id, second)).status).toBe(404)

  // Answered, the video goes with it, bytes and all.
  room().event_ack(sent.id, 'received')
  room().event_ack(sent.id, 'updated', 'The hinge sticks at two seconds.')
  expect((await hosted(sent.id)).status).toBe(404)
  expect(disk.video_files()).toEqual([])
  expect((await send(message(video, 1, 'what goes wrong here?'))).status).toBe(200)
  expect((await send(message(video, 2))).status).toBe(409)
  registry.close()
})

test('a video two open requests name stays until the last of them ends', async () => {
  const { session, film, send, room, disk, registry } = setup()
  const { video: kept } = await (await film(mp4(6))).json()
  const video = { session, ...kept }
  const first = await (await send(message(video, 1))).json()
  const second = await (await send(message(video, 2, 'and again'))).json()
  expect(first.video).toEqual(video)
  expect(room().event_stop(first.id)).toMatchObject({ stopped: true })
  expect(disk.video_files().map((file) => file.name)).toEqual([video.sha256])
  expect(room().event_stop(second.id)).toMatchObject({ stopped: true })
  expect(disk.video_files()).toEqual([])
  registry.close()
})

test('a video no message named is swept after a day; one an open request names stays', async () => {
  const { session, film, send, disk, registry, days, env } = setup()
  const { video: named } = await (await film(mp4(7))).json()
  const { video: unsent } = await (await film(mp4(8))).json()
  await send(message({ session, ...named }, 1))
  days(0.5)
  expect((await film(mp4(9))).status).toBe(200)
  expect(disk.video_files()).toHaveLength(3)
  days(0.6)
  expect((await film(mp4(10))).status).toBe(200)
  const left = disk.video_files().map((file) => file.name)
  expect(left.sort()).toEqual([named.sha256, sha(mp4(9)), sha(mp4(10))].sort())
  expect(left).not.toContain(unsent.sha256)

  // Opened again a day on, the board lets go of what nothing names.
  registry.close()
  days(1.1)
  const reopened = BoardRegistry.open(env)
  expect(reopened.board(session).kind).toBe('board')
  expect(disk.video_files().map((file) => file.name)).toEqual([named.sha256])
  reopened.close()
})

test('a board holds a bounded amount of video, counting what is still arriving', async () => {
  const { film, disk, registry, days, env } = setup()

  // A video nearly as large as all a board keeps, sent a moment ago, stands in the way.
  const files = disk.video_files.bind(disk)
  const remove = disk.video_remove.bind(disk)
  const modified_ms = env.time.now_ms()
  const filler = { name: sha(mp4(11)), bytes: videos_bytes_max - 1024, modified_ms }
  let filled = true
  disk.video_files = () => [...files(), ...(filled ? [filler] : [])]
  disk.video_remove = (name) => (name === filler.name ? (filled = false) : remove(name))
  const full = await film(mp4(12, 2048))
  expect(full.status).toBe(507)
  expect((await full.json()).code).toBe('videos_full')
  expect(filled).toBe(true)

  // Once it has waited its day with nothing naming it, it is let go to make room.
  days(1.1)
  expect((await film(mp4(12, 2048))).status).toBe(200)
  expect(filled).toBe(false)

  // Four arrive at once at most; a fifth is asked to wait.
  const held: ReadableStreamDefaultController<Uint8Array>[] = []
  const slow = () =>
    film(
      new ReadableStream<Uint8Array>({ start: (controller) => void held.push(controller) }),
      'video/mp4',
      1024,
    )
  const arriving = [slow(), slow(), slow(), slow()]
  await Bun.sleep(10)
  expect((await film(mp4(13))).status).toBe(429)

  for (const controller of held) controller.error(Error('gone'))

  for (const response of await Promise.all(arriving)) expect(response.status).toBe(400)

  expect((await film(mp4(13))).status).toBe(200)
  registry.close()
})

test('a request carries a video beside words, pictures or a recording, never shapes', () => {
  const session = 'aaaaaaaaaaaaaaaa'
  const video = { session, type: 'video/webm', bytes: 9, sha256: 'a'.repeat(64) }
  const words = { request_id: request_id(1), include_sketch: false, text: 'see' }
  expect(event_request_complete({ ...words, video } as never)).toBe(true)
  expect(event_request_complete({ ...words, video, include_sketch: true } as never)).toBe(false)
  expect(event_request_complete({ ...words, video: { ...video, bytes: 0 } } as never)).toBe(false)
  expect(video_ref_valid({ ...video, seconds: 0 })).toBe(false)
  expect(video_ref_valid({ ...video, seconds: 1.25 })).toBe(false)
  expect(video_ref_valid({ ...video, seconds: 61.5 })).toBe(true)
  expect(video_ref_valid({ ...video, type: 'video/avi' })).toBe(false)
  expect(video_ref_valid({ ...video, extra: 1 })).toBe(false)
  expect(video_ref_valid(video, 'aaaaaaaaaaaaaaab')).toBe(false)
  expect(video_container(new Uint8Array(webm.subarray(0, 11)))).toBeNull()
  const item = {
    id: '00000000-0000-4000-8000-000000000001',
    request_id: null,
    kind: 'sketch_notify',
    include_sketch: false,
    filmed: true,
    text: null,
    sketch_hash: null,
    shapes_count: null,
    created_at_ms: 1,
    state: 'queued',
    status: null,
    reply: null,
    answer_seq: null,
    answered_at_ms: null,
    canvas_revision: null,
  }
  expect(chat_item_valid(item)).toBe(true)
  expect(chat_item_valid({ ...item, filmed_seconds: 4.2 })).toBe(true)
  expect(chat_item_valid({ ...item, filmed: undefined, filmed_seconds: 4.2 })).toBe(false)
  expect(chat_item_valid({ ...item, include_sketch: true })).toBe(false)
})

test('on disk a video is written as it comes, renamed whole, and goes with its board', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-video-')))

  try {
    const storage = session_storage(root)
    const id = 'aaaaaaaaaaaaaaaa'
    const disk = storage.disk_board(id)
    const videos = path.join(root, 'sessions', id, 'videos')
    const bytes = mp4(14, 300_000)
    const upload = await disk.video_upload(0)
    await upload.write(bytes.subarray(0, 100_000))
    const [partial] = fs.readdirSync(videos)
    expect(partial).toMatch(/^[a-f0-9]{32}\.part$/)
    expect(fs.statSync(path.join(videos, partial!)).mode & 0o777).toBe(0o600)
    await upload.write(bytes.subarray(100_000))
    const now_ms = 1_700_000_000_000
    await upload.keep(sha(bytes), now_ms)
    expect(fs.readdirSync(videos)).toEqual([sha(bytes)])
    expect(disk.video_info(sha(bytes))).toMatchObject({ bytes: bytes.length, modified_ms: now_ms })
    const kept = await disk.video_blob(sha(bytes))
    expect(Buffer.from(await kept!.arrayBuffer()).equals(bytes)).toBe(true)

    // One thrown away leaves nothing; nor does a link or a stranger's file count as a video.
    const thrown = await disk.video_upload(0)
    await thrown.write(bytes.subarray(0, 10))
    await thrown.discard()
    fs.symlinkSync(path.join(videos, sha(bytes)), path.join(videos, sha(mov)))
    fs.writeFileSync(path.join(videos, 'notes.txt'), 'mine')
    expect(disk.video_files().map((file) => file.name)).toEqual([sha(bytes)])
    expect(disk.video_info(sha(mov))).toBeNull()
    expect(disk_open(path.join(root, 'sessions', id)).video_files()).toHaveLength(1)

    storage.disk_remove(id)
    expect(fs.existsSync(path.join(videos, sha(bytes)))).toBe(false)
    expect(fs.readdirSync(videos)).toEqual(['notes.txt'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

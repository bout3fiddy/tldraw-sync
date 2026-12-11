// A board's pictures: what is kept, what is refused, and what the canvas may name.

import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { png_make, red, screen_quarters } from '../../tests/picture_file'
import {
  picture_asset_id,
  picture_copy_width,
  picture_src,
  picture_src_drawn,
  pictures_count_max,
  pictures_page_max,
} from '../shared/board_picture'
import { whiteboard_protocol } from '../shared/whiteboard'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardPictures, png_measure } from './board_pictures'
import { BoardRegistry } from './board_registry'
import { picture_get_route } from './http_picture'
import { whiteboard_route } from './http_whiteboard'
import { png_decode } from './png_scale'
import { StorageError } from './storage'

const key = '1'.repeat(64)
const owner = 'session-one'
// Each shade a picture of its own, for as many as a board keeps.
const picture = (shade = 0) => png_make(3, 2, () => [shade % 256, Math.floor(shade / 256), red[2]])

test('a picture is a whole PNG, and anything else is not one', () => {
  const png = picture()
  expect(png_measure(png)).toEqual({ width: 3, height: 2 })
  expect(png_measure(png.subarray(0, png.length - 1))).toBeNull()
  expect(png_measure(Buffer.concat([png, Buffer.from([0])]))).toBeNull()
  expect(png_measure(Buffer.from('<svg/>'.padEnd(80)))).toBeNull()
  const flipped = Buffer.from(png)
  flipped[flipped.length - 20]! ^= 1
  expect(png_measure(flipped)).toBeNull()
  const wide = Buffer.from(png)
  wide.writeUInt32BE(9000, 16)
  expect(png_measure(wide)).toBeNull()
})

test('a picture is kept once and is on disk before it is named; a refusal changes nothing', () => {
  const disk = new SimulatedDisk()
  const pictures = BoardPictures.open(disk)
  const kept = pictures.put(picture())

  if (typeof kept === 'string') throw new Error(kept)

  expect(kept).toMatchObject({ width: 3, height: 2, bytes: picture().length })
  expect(disk.picture_hashes()).toEqual([kept.hash])
  expect(pictures.put(picture())).toEqual(kept)
  expect(pictures.put(Buffer.from('not a picture'))).toBe('not_png')
  expect(disk.picture_hashes()).toEqual([kept.hash])

  // The write fails: nothing is known that is not on disk, and the board opens as it was.
  disk.write_fault_armed = true
  expect(() => pictures.put(picture(1))).toThrow(SimulatedCrash)
  expect(disk.picture_hashes()).toEqual([kept.hash])
  const reopened = BoardPictures.open(disk)
  expect(reopened.info(kept.hash)).toEqual(kept)
  expect(Buffer.from(reopened.read(kept.hash)!)).toEqual(picture())
  expect(reopened.keep(new Set())).toBe(1)
  expect(disk.picture_hashes()).toEqual([])
})

test('a board holds a bounded number of pictures, and a damaged one stops it opening', () => {
  const disk = new SimulatedDisk()
  const pictures = BoardPictures.open(disk)

  for (let shade = 0; shade < pictures_count_max; shade++) {
    expect(typeof pictures.put(picture(shade))).toBe('object')
  }

  expect(pictures.put(picture(pictures_count_max))).toBe('full')
  expect(disk.picture_hashes()).toHaveLength(pictures_count_max)
  disk.picture_write('a'.repeat(64), picture(200))
  expect(() => BoardPictures.open(disk)).toThrow(StorageError)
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
  const env = registry_environment_simulated(new VirtualTime())
  let registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = request('link', key, { owner, protocol: whiteboard_protocol })
  const binding = await (await whiteboard_route(link, registry, 'default', key, true)).json()
  const session = String(binding.session)
  const run = async (action: string, value?: object, token = String(binding.token)) => {
    const asked = request(action, token, value)
    const answer = await whiteboard_route(asked, registry, session, key, true)
    return { status: answer.status, body: (await answer.json()) as Record<string, any> }
  }
  const board = () => {
    const lookup = registry.board(session)

    if (lookup.kind !== 'board') throw new Error(lookup.kind)

    return lookup.board
  }
  const restart = () => {
    registry.close()
    registry = BoardRegistry.open(env)
  }
  return { run, board, restart, close: () => registry.close() }
}

const image = (asset_id: string, id = 'shape:new-picture') => ({
  id,
  typeName: 'shape',
  type: 'image',
  parentId: 'page:page',
  index: 'a1',
  x: 0,
  y: 0,
  rotation: 0,
  isLocked: false,
  opacity: 1,
  meta: {},
  props: {
    assetId: asset_id,
    w: 3,
    h: 2,
    playing: true,
    url: '',
    crop: null,
    flipX: false,
    flipY: false,
    altText: '',
  },
})
const picture_hash = (shade: number) => {
  return createHash('sha256').update(picture(shade)).digest('hex')
}
const edit = (adds: object[], request_id: string, base_sequence = 1) => {
  return { request_id, base_sequence, adds, updates: [], deletes: [] }
}

test('an agent gives the board a picture and places it; it is there after a restart', async () => {
  const { run, board, restart, close } = await linked()
  const png = picture().toString('base64')
  expect((await run('picture', { png: 'bm90IGEgcGljdHVyZQ==' })).status).toBe(415)
  expect((await run('picture', { png, name: 'x' })).status).toBe(400)
  expect((await run('picture', { png }, 'f'.repeat(64))).status).toBe(403)

  const kept = await run('picture', { png })
  expect(kept).toMatchObject({ status: 200, body: { width: 3, height: 2 } })
  const { hash, asset_id } = kept.body
  expect(asset_id).toBe(picture_asset_id(hash))
  expect(board().picture_kept(hash)).toBe(true)

  const placed = await run('native/edit', edit([image(asset_id)], 'place_picture'))
  expect(placed).toMatchObject({ status: 200, body: { result: 'written' } })
  restart()
  expect(board().picture_kept(hash)).toBe(true)
  expect(Buffer.from(board().picture_read(hash)!)).toEqual(picture())
  expect(board().shapes()).toMatchObject([{ type: 'image' }])
  close()
})

test('a canvas names only pictures its board keeps, and holds nothing from elsewhere', async () => {
  const { run, board, close } = await linked()
  const absent = await run('native/edit', edit([image(`asset:${'b'.repeat(64)}`)], 'no_picture'))
  expect(absent.status).toBe(400)
  expect(absent.body.errors[0]).toContain('names a picture this board keeps')
  const outside = await run('native/edit', edit([image('asset:elsewhere')], 'outside_asset'))
  expect(outside.status).toBe(400)

  const { asset_id } = (await run('picture', { png: picture().toString('base64') })).body
  const props = { ...image(asset_id).props, url: 'https://x.test' }
  const linked_out = { ...image(asset_id), props }
  expect((await run('native/edit', edit([linked_out], 'picture_link'))).status).toBe(400)

  for (const type of ['embed', 'bookmark']) {
    const foreign = { ...image(asset_id), type }
    const refused = await run('native/edit', edit([foreign], `foreign_${type}`))
    expect(refused.status).toBe(400)
    expect(refused.body.errors[0]).toContain(`a board holds no ${type}`)
  }

  // A video shape plays only a video the board shows (`canvas_video.test.ts`), not a picture.
  const video = { id: 'shape:new-video', type: 'video', props: { assetId: asset_id, w: 3, h: 2 } }
  const played = await run('native/edit', edit([video], 'picture_played'))
  expect(played.status).toBe(400)
  expect(played.body.errors[0]).toContain('a video names one this board keeps')

  expect(board().shapes()).toEqual([])
  close()
})

test('a page shows a bounded number of pictures; another page has room of its own', async () => {
  const { run, board, close } = await linked()
  const keep = (shade: number, page: string) => {
    return run('picture', { png: picture(shade).toString('base64'), page })
  }
  const adds = []

  for (let shade = 0; shade < pictures_page_max; shade++) {
    const { asset_id } = (await keep(shade, 'page:page')).body
    adds.push(image(asset_id, `shape:new-p${shade}`))
  }

  expect((await run('native/edit', edit(adds, 'page_full'))).status).toBe(200)
  const refused = await keep(pictures_page_max, 'page:page')
  expect(refused).toMatchObject({ status: 409, body: { code: 'page_pictures_full' } })
  expect(board().picture_info(picture_hash(pictures_page_max))).toBeNull()

  // The same picture again on its own page, and a new one on another page, are kept.
  expect((await keep(0, 'page:page')).status).toBe(200)
  expect((await keep(pictures_page_max, 'page:other')).status).toBe(200)
  expect((await run('picture', { png: picture().toString('base64'), page: 'x' })).status).toBe(400)
  close()
})

test('an unshown picture goes as the board opens; one Undo could restore stays', async () => {
  const { run, board, restart, close } = await linked()
  const first = (await run('picture', { png: picture(1).toString('base64') })).body
  const second = (await run('picture', { png: picture(2).toString('base64') })).body
  const placed = await run('native/edit', edit([image(first.asset_id)], 'place_first'))
  const id = String(placed.body.minted[0].id)
  const scene = (await run('native/scene')).body
  const deletes = [{ id, base_hash: scene.hashes[id] }]
  const taken = { ...edit([], 'take_first', scene.base_sequence), deletes }
  expect((await run('native/edit', taken)).status).toBe(200)
  expect(board().shapes()).toEqual([])
  restart()

  // The first is on no canvas, but a retained revision could put it back. The second never was.
  expect(board().picture_kept(first.hash)).toBe(true)
  expect(board().picture_kept(second.hash)).toBe(false)
  expect(board().picture_read(second.hash)).toBeNull()
  close()
})

test('a page is sent a picture no wider than it draws it, at the widths of copies', () => {
  // A copy is a power of two wide, no narrower than what is drawn, and narrower than the
  // picture: otherwise the picture itself is sent.
  expect(picture_copy_width(2880, 10)).toBe(64)
  expect(picture_copy_width(2880, 257)).toBe(512)
  expect(picture_copy_width(2880, 512)).toBe(512)
  expect(picture_copy_width(2880, 2049)).toBeNull()
  expect(picture_copy_width(60, 10)).toBeNull()
  expect(picture_copy_width(2880, Number.POSITIVE_INFINITY)).toBeNull()
  const src = picture_src('7592756392000006', 'a'.repeat(64))
  expect(picture_src_drawn(src, 2880, 300)).toBe(`${src}&w=512`)
  expect(picture_src_drawn(src, 2880, 3000)).toBe(src)
})

test('a picture is fetched whole or as a copy, and only at a width copies are', async () => {
  const { run, board, close } = await linked()
  const png = screen_quarters(1180, 820)
  const { hash } = (await run('picture', { png: png.toString('base64') })).body
  const session = board().session
  const get = async (query: string) => {
    const url = new URL(`http://127.0.0.1${picture_src(session, hash)}${query}`)
    const answer = await picture_get_route(board(), url)
    const bytes = new Uint8Array(await answer.arrayBuffer())
    return { status: answer.status, headers: answer.headers, bytes }
  }

  const whole = await get('')
  expect(whole.status).toBe(200)
  expect(Buffer.from(whole.bytes)).toEqual(png)

  const copy = await get('&w=256')
  expect(copy.status).toBe(200)
  expect(copy.headers.get('cache-control')).toContain('immutable')
  expect(png_decode(copy.bytes)).toMatchObject({ width: 256, height: 178 })
  expect(copy.bytes.byteLength).toBeLessThan(png.byteLength)
  expect(Buffer.from((await get('&w=256')).bytes)).toEqual(Buffer.from(copy.bytes))

  // Two asked for at once are made once, and both are the same copy.
  const [one, two] = await Promise.all([get('&w=512'), get('&w=512')])
  expect(Buffer.from(one.bytes)).toEqual(Buffer.from(two.bytes))

  for (const width of ['32', '300', '2048', '4096', '-64', '64.0', '1e3', '', 'wide']) {
    const refused = await get(`&w=${width}`)
    expect({ width, status: refused.status }).toEqual({ width, status: 400 })
  }

  const elsewhere = new URL(`http://127.0.0.1${picture_src(session, 'b'.repeat(64))}&w=64`)
  expect((await picture_get_route(board(), elsewhere)).status).toBe(404)
  close()
})

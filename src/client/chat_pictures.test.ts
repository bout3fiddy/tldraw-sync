// Several pictures on one message, as a device holds them: appended up to a count and a
// total size, kept with the draft and with the request, and remembered small once sent.

import { expect, test } from 'bun:test'
import { pictures_base64_max, pictures_count_max, type CropDraft } from '../shared/chat_crop'
import {
  draft_load,
  draft_save,
  pictures_added,
  pictures_fields,
  pictures_of,
  send_prepare,
  SendError,
  type Draft,
  type DraftStores,
} from './chat_delivery'
import { thread_entries } from './chat_thread'
import {
  film_key,
  thumbs_added,
  thumbs_bounded,
  thumbs_length_max,
  thumbs_read,
  thumbs_requests_max,
} from './picture_thumbs'

const session = 'abcdabcdabcdabcd'

// A PNG as far as a draft is checked on a device: a true header, then filler of a length.
function picture(edge: number, length = 64): CropDraft {
  const header = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(header)
  header.writeUInt32BE(edge, 16)
  header.writeUInt32BE(edge, 20)
  const png = header.toString('base64').padEnd(length, 'A')
  return { session, width: edge, height: edge, png }
}

function stores_new(): DraftStores {
  const local = new Map<string, string>()
  return {
    local: {
      getItem: (name) => local.get(name) ?? null,
      setItem: (name, value) => void local.set(name, value),
      removeItem: (name) => void local.delete(name),
    },
    tab: { getItem: () => null, removeItem: () => undefined },
  }
}

test('pictures are appended up to ten, and the eleventh says why it is not', () => {
  let held: CropDraft[] = []

  for (let edge = 1; edge <= pictures_count_max; edge++) held = pictures_added(held, picture(edge))

  expect(held.map((p) => p.width)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  expect(() => pictures_added(held, picture(11))).toThrow(SendError)
  expect(() => pictures_added(held, picture(11))).toThrow('up to 10 pictures')
  expect(pictures_fields(held)).toEqual({ crop: held[0], crops: held.slice(1) })
  expect(pictures_fields(held.slice(0, 1))).toEqual({ crop: held[0], crops: undefined })
  expect(pictures_fields([])).toEqual({ crop: undefined, crops: undefined })
  expect(pictures_of(pictures_fields(held))).toEqual(held)
})

test('pictures too large together are refused at the limit, and fit just under it', () => {
  const half = picture(8, pictures_base64_max / 2)
  expect(pictures_added([half], half)).toHaveLength(2)
  expect(() => pictures_added([half, half], picture(1, 64))).toThrow('too large to send together')
  const under = picture(8, pictures_base64_max / 2 - 64)
  expect(pictures_added([half, under], picture(1, 64))).toHaveLength(3)
})

test('a draft and its request keep every picture in order across a reload', () => {
  const stores = stores_new()
  const held = [picture(2), picture(3), picture(4)]
  const draft: Draft = { text: 'These', include_sketch: false, pending: null }
  draft_save(session, stores, { ...draft, ...pictures_fields(held) })
  expect(pictures_of(draft_load(session, stores))).toEqual(held)

  const { crop, crops } = pictures_fields(held)
  const pending = send_prepare('These', undefined, crop, undefined, crops)
  expect(pictures_of(pending)).toEqual(held)
  draft_save(session, stores, { ...draft, text: '', pending })
  expect(pictures_of(draft_load(session, stores).pending!)).toEqual(held)
  expect(send_prepare('One', undefined, crop)).not.toHaveProperty('crops')
})

// Regression: a recording held beside a picture was saved and then refused on the next load,
// so a reload left the field shut with "Cannot read this board’s draft".
test('a draft that holds a recording beside pictures is read again after a reload', () => {
  const stores = stores_new()
  const held = [picture(2), picture(3)]
  const voice = { session, type: 'audio/webm' as const, seconds: 2.5, audio: 'AAAA' }
  const draft: Draft = { text: 'And this', include_sketch: false, pending: null, voice }
  draft_save(session, stores, { ...draft, ...pictures_fields(held) })
  const read = draft_load(session, stores)
  expect(pictures_of(read)).toEqual(held)
  expect(read.voice).toEqual(voice)
  expect(read.text).toBe('And this')
})

test('a saved draft with more pictures than a message carries is refused, not trimmed', () => {
  const write = (fields: object) => {
    const stores = stores_new()
    const draft = { text: '', include_sketch: false, pending: null, ...fields }
    stores.local.setItem(`tldraw-sync.chat.${session}`, JSON.stringify(draft))
    return () => draft_load(session, stores)
  }
  const ten = Array.from({ length: 10 }, (_, index) => picture(index + 2))
  expect(write({ crop: picture(1), crops: ten.slice(0, 3) })).not.toThrow()
  expect(write({ crop: picture(1), crops: ten.slice(0, 9) })).not.toThrow()
  expect(write({ crop: picture(1), crops: ten })).toThrow('cropped image')
  expect(write({ crops: [picture(2)] })).toThrow('cropped image')
  expect(write({ crop: picture(1), crops: [] })).toThrow('cropped image')
  expect(write({ crop: picture(1), crops: [{ ...picture(2), session: 'f'.repeat(16) }] })).toThrow(
    'cropped image',
  )
  const selection = { session, ids: ['shape:a'], hash: '0'.repeat(16) }
  expect(write({ crop: picture(1), crops: [picture(2)], selection })).toThrow('cropped image')
})

const id = (n: number) => `018f3f2a-0000-7000-8000-${String(n).padStart(12, '0')}`

// A thumbnail as this page writes one: a PNG data URL no more than a hundred pixels a side.
const thumb = (edge = 96, length = 64) => `data:image/png;base64,${picture(edge, length).png}`

test('only thumbnails this page could have written are read back', () => {
  const kept = { [id(1)]: [thumb()], [id(2)]: [thumb(48), thumb(96)] }
  expect(thumbs_read(JSON.stringify(kept))).toEqual(kept)
  expect(thumbs_read(null)).toEqual({})
  expect(thumbs_read('{')).toEqual({})
  expect(thumbs_read('[]')).toEqual({})

  for (const bad of [
    { 'not-a-request': [thumb()] },
    { [id(3)]: [] },
    { [id(3)]: Array(11).fill(thumb()) },
    { [id(3)]: [thumb(101)] },
    { [id(3)]: ['data:image/svg+xml;base64,AAAA'] },
    { [id(3)]: ['https://example.invalid/a.png'] },
    { [id(3)]: thumb() },
  ]) {
    expect(thumbs_read(JSON.stringify({ ...kept, ...bad }))).toEqual(kept)
  }
})

test('a sent video is remembered by one frame, kept beside its request’s pictures', () => {
  const kept = { [id(1)]: [thumb()], [film_key(id(1))]: [thumb(64)] }
  expect(thumbs_read(JSON.stringify(kept))).toEqual(kept)
  const bad = { [film_key(id(2))]: [thumb(), thumb()], [`${id(3)}:audio`]: [thumb()] }
  expect(thumbs_read(JSON.stringify({ ...kept, ...bad }))).toEqual(kept)
  expect(thumbs_added({}, film_key(id(4)), [thumb()])).toEqual({ [film_key(id(4))]: [thumb()] })
})

test('the oldest thumbnails are let go first, by count and by length', () => {
  let thumbs = {}

  for (let n = 1; n <= thumbs_requests_max + 2; n++) thumbs = thumbs_added(thumbs, id(n), [thumb()])

  expect(Object.keys(thumbs)).toHaveLength(thumbs_requests_max)
  expect(Object.keys(thumbs)[0]).toBe(id(3))
  expect(Object.keys(thumbs_added(thumbs, id(3), [thumb(48)])).at(-1)).toBe(id(3))

  const heavy = [thumb(96, 30_000), thumb(96, 30_000), thumb(96, 30_000), thumb(96, 30_000)]
  const many = Object.fromEntries(Array.from({ length: 8 }, (_, n) => [id(n + 1), heavy]))
  const bounded = thumbs_bounded(many)
  const length = Object.values(bounded).flat().join('').length
  expect(length).toBeLessThanOrEqual(thumbs_length_max)
  expect(Object.keys(bounded)).toEqual([id(5), id(6), id(7), id(8)])

  // Ten at the most a thumbnail may be are one message, kept whole whatever else is let go.
  const widest = Array<string>(10).fill(thumb(96, 32768 - 'data:image/png;base64,'.length))
  expect(thumbs_read(JSON.stringify({ [id(9)]: widest }))).toEqual({ [id(9)]: widest })
  const newest = thumbs_added(bounded, id(9), widest)
  expect(Object.keys(newest)).toEqual([id(8), id(9)])
  expect(newest[id(9)]).toEqual(widest)
  expect(Object.keys(thumbs_added(newest, id(10), widest))).toEqual([id(10)])
})

test('a sent message says how many pictures went with it, by the request they went with', () => {
  const { crop, crops } = pictures_fields([picture(2), picture(3)])
  const send = send_prepare('Two', undefined, crop, undefined, crops)
  const local = { send, state: 'sending' as const, at_ms: 5, detail: '' }
  const [mine] = thread_entries([], [local], null)
  expect(mine).toMatchObject({ cropped: true, pictures_count: 2, request_id: send.request_id })
  const one = send_prepare('One', undefined, crop)
  const [single] = thread_entries([], [{ ...local, send: one }], null)
  expect(single).toMatchObject({ cropped: true, request_id: one.request_id })
  expect(single).not.toHaveProperty('pictures_count')
})

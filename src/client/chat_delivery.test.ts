// What a device keeps of a board's chat between visits, and what it sends. A note an earlier
// page kept in the tab moves to the device once, with its unsent request, which carried the
// sketch as every send then did. A request for the retired Interpret is never sent again, and
// the words written with it are kept. Words alone never read the sketch.

import { afterEach, expect, test } from 'bun:test'
import {
  draft_empty,
  draft_filmed,
  draft_key,
  draft_load,
  draft_parked_load,
  draft_parked_save,
  draft_save,
  send_prepare,
  SendError,
  type DraftStores,
} from './chat_delivery'

const session = 'abcdabcdabcdabcd'
const request_id = '018f3f2a-0000-7000-8000-000000000001'
const local = new Map<string, string>()
const tab = new Map<string, string>()
const stores: DraftStores = {
  local: {
    getItem: (name) => local.get(name) ?? null,
    setItem: (name, value) => void local.set(name, value),
    removeItem: (name) => void local.delete(name),
  },
  tab: {
    getItem: (name) => tab.get(name) ?? null,
    removeItem: (name) => void tab.delete(name),
  },
}

afterEach(() => {
  local.clear()
  tab.clear()
})

const legacy_pending = (kind: string) => ({
  kind,
  sketch_hash: '0'.repeat(16),
  request_id,
  text: 'Keep the left column.',
})

test('a note an earlier page kept moves to this device once, its request with the sketch', () => {
  const saved = { text: 'And the right one.', pending: legacy_pending('sketch_notify') }
  tab.set('tldraw-sync.notify.abcdabcdabcdabcd', JSON.stringify(saved))
  tab.set('tldraw-sync.inbox.abcdabcdabcdabcd', '[]')
  const draft = draft_load(session, stores)
  expect<unknown>(draft).toEqual({
    text: 'And the right one.',
    include_sketch: false,
    pending: { ...legacy_pending('sketch_notify'), include_sketch: true },
  })

  // Moved, not copied: the tab keeps nothing of it, and the next load reads the device's.
  expect(tab.size).toBe(0)
  expect(JSON.parse(local.get(draft_key(session))!)).toEqual(draft)
  expect(draft_load(session, stores)).toEqual(draft)
})

test('an unsent Interpret from before the upgrade is dropped, and its words are kept', () => {
  const saved = { text: 'Keep it.', interpret: true, pending: legacy_pending('interpret_request') }
  tab.set('tldraw-sync.notify.abcdabcdabcdabcd', JSON.stringify(saved))
  expect(draft_load(session, stores)).toEqual({
    text: 'Keep it.',
    include_sketch: false,
    pending: null,
  })
  expect(draft_load('default', stores)).toEqual({ text: '', include_sketch: false, pending: null })
})

test('a draft this page did not write is refused, never guessed at', () => {
  const pending = { ...legacy_pending('sketch_notify'), include_sketch: true }
  const words = { kind: 'sketch_notify', request_id, include_sketch: false, text: 'Hi' }

  for (const damaged of [
    { text: 5, include_sketch: false, pending: null },
    { text: '', pending: null },
    { text: 'x'.repeat(24577), include_sketch: false, pending: null },
    { text: '', include_sketch: false, pending: { ...pending, kind: 'run_code' } },
    { text: '', include_sketch: false, pending: { ...pending, sketch_hash: 'nope' } },
    { text: '', include_sketch: false, pending: { ...pending, request_id: '1' } },
    { text: '', include_sketch: false, pending: { ...pending, text: '\x00' } },
    { text: '', include_sketch: false, pending: { ...words, text: ' ' } },
    { text: '', include_sketch: false, pending: { ...words, sketch_hash: '0'.repeat(16) } },
  ]) {
    local.set(draft_key(session), JSON.stringify(damaged))
    expect(() => draft_load(session, stores)).toThrow()
  }

  const kept = { text: 'Next', include_sketch: true, pending: words as never }
  draft_save(session, stores, kept)
  expect(draft_load(session, stores)).toEqual({ ...kept, include_sketch: false })
})

test('words alone take no canvas; a board selection alone is a complete request', () => {
  const selection = { session, ids: ['shape:left'], hash: 'a'.repeat(16) }
  const words = send_prepare('Say it times out')
  expect(words).toMatchObject({
    kind: 'sketch_notify',
    include_sketch: false,
    text: 'Say it times out',
  })
  expect(words).not.toHaveProperty('sketch_hash')
  expect(words).not.toHaveProperty('selection')
  expect(() => send_prepare('  ')).toThrow(SendError)
  expect(() => send_prepare('🌱'.repeat(4001), selection)).toThrow(SendError)

  const selected = send_prepare('', selection)
  expect(selected).toMatchObject({ include_sketch: false, selection })
  expect(selected).not.toHaveProperty('text')
  const draft = { text: '', include_sketch: false, selection, pending: selected }
  draft_save(session, stores, draft)
  expect(draft_load(session, stores)).toEqual(draft)
  local.set(draft_key('default'), JSON.stringify(draft))
  expect(() => draft_load('default', stores)).toThrow()
})

test('a video already on the Mac is a complete request, kept in the draft by its hash', () => {
  const video = { session, type: 'video/quicktime' as const, bytes: 9, sha256: 'b'.repeat(64) }
  const filmed = send_prepare('', undefined, undefined, undefined, undefined, video)
  expect(filmed).toMatchObject({ include_sketch: false, video })
  expect(filmed).not.toHaveProperty('text')
  const draft = { text: 'and this', include_sketch: false, video, pending: null }
  draft_save(session, stores, draft)
  expect(draft_load(session, stores)).toEqual(draft)
  draft_save(session, stores, { ...draft, video: undefined, pending: filmed })
  expect(draft_load(session, stores).pending).toEqual(filmed)

  // Another board's video, or one beside shapes, is not this board's draft.
  local.set(draft_key('default'), JSON.stringify(draft))
  expect(() => draft_load('default', stores)).toThrow()
  const selection = { session, ids: ['shape:left'], hash: 'a'.repeat(16) }
  local.set(draft_key(session), JSON.stringify({ ...draft, selection }))
  expect(() => draft_load(session, stores)).toThrow()
})

// A device's storage with room for `quota` characters, as Safari's has for a few million.
function storage_small(quota: number) {
  const held = new Map<string, string>()
  const used = () => [...held].reduce((sum, [name, value]) => sum + name.length + value.length, 0)
  return {
    held,
    get length() {
      return held.size
    },
    key: (index: number) => [...held.keys()][index] ?? null,
    getItem: (name: string) => held.get(name) ?? null,
    removeItem: (name: string) => void held.delete(name),
    setItem: (name: string, value: string) => {
      const before = held.get(name)
      held.set(name, value)

      if (used() <= quota) return

      if (before === undefined) held.delete(name)
      else held.set(name, before)

      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    },
  }
}

test('a full device lets go of pictures parked on other boards, never of words or requests', () => {
  const small = storage_small(5000)
  const picture = { png: 'p'.repeat(1800) }
  const parked = (text: string) => ({ text, include_sketch: false, crop: picture })
  const other = draft_key('1111111111111111')
  const sending = draft_key('2222222222222222')
  const pending = { ...send_prepare('On its way.'), crop: { png: 'q'.repeat(1800) } }
  small.setItem(other, JSON.stringify({ ...parked('Parked words'), pending: null }))
  small.setItem(sending, JSON.stringify({ text: '', include_sketch: false, pending }))
  small.setItem('unrelated', 'x'.repeat(200))
  const limited: DraftStores = { local: small, tab: stores.tab }
  const draft = { text: 'w'.repeat(1500), include_sketch: false, pending: null }
  draft_save(session, limited, draft)
  expect(JSON.parse(small.getItem(draft_key(session))!)).toEqual(draft)
  expect(JSON.parse(small.getItem(other)!)).toEqual({
    text: 'Parked words',
    include_sketch: false,
    pending: null,
  })
  expect(JSON.parse(small.getItem(sending)!).pending.crop.png).toHaveLength(1800)
  expect(small.getItem('unrelated')).toHaveLength(200)

  // With nothing left to let go, the save fails as it did, and what was stored stays.
  const more = { ...draft, text: 'w'.repeat(4000) }
  expect(() => draft_save(session, limited, more)).toThrow('quota')
  expect(JSON.parse(small.getItem(draft_key(session))!)).toEqual(draft)
})

test('a request made beside the field is remembered as such while it waits, and no longer', () => {
  const pending = send_prepare('Comments on shapes:\n1. [shape:a] Bolder', {
    session,
    ids: ['shape:a'],
    hash: '0'.repeat(16),
  })
  const draft = { text: 'Still typing', include_sketch: false, pending, aside: true as const }
  draft_save(session, stores, draft)
  expect(draft_load(session, stores)).toEqual(draft)
  draft_save(session, stores, { ...draft, pending: null })
  expect(draft_load(session, stores)).toEqual({
    text: 'Still typing',
    include_sketch: false,
    pending: null,
  })
})

test('a request names the page it was sent from only as a page id', () => {
  expect(send_prepare('Here', undefined, undefined, undefined, undefined, undefined, 'page:b'))
    .toMatchObject({ text: 'Here', page: 'page:b' })
  expect(send_prepare('Here')).not.toHaveProperty('page')
  expect(() =>
    send_prepare('Here', undefined, undefined, undefined, undefined, undefined, 'shape:b'),
  ).toThrow()
})

test('each chat of a board keeps its own message, put by while another is on screen', () => {
  const chat = 'm-0123456789abcdef-1'
  const other = 'm-0123456789abcdef-2'
  const video = { session, type: 'video/webm' as const, bytes: 3, sha256: 'a'.repeat(64) }
  expect(draft_parked_load(session, stores, chat)).toEqual({ ...draft_empty, chat })

  // Put by with its words and its video, it is taken up as it was, for its chat alone.
  const message = { ...draft_empty, text: 'For the first', video, chat }
  draft_parked_save(session, stores, message)
  expect(draft_parked_load(session, stores, chat)).toEqual(message)
  expect(draft_parked_load(session, stores, other)).toEqual({ ...draft_empty, chat: other })
  expect(draft_load(session, stores)).toEqual(draft_empty)

  // The request in flight is the board's: it is never put by with a chat's message.
  const pending = send_prepare('@Second on its way')
  draft_parked_save(session, stores, { ...message, pending, aside: true })
  expect(draft_parked_load(session, stores, chat)).toEqual(message)

  // Nothing written leaves nothing behind.
  draft_parked_save(session, stores, { ...draft_empty, chat })
  expect([...local.keys()]).toEqual([])

  // The board's draft says which chat its message is written in.
  draft_save(session, stores, { ...message, pending })
  expect(draft_load(session, stores)).toEqual({ ...message, pending })
  local.set(draft_key(session), JSON.stringify({ ...message, chat: '' }))
  expect(() => draft_load(session, stores)).toThrow()
})

test('a video that arrives takes the place of shapes, and waits while the field sends', () => {
  const video = { session, type: 'video/webm' as const, bytes: 3, sha256: 'b'.repeat(64) }
  const selection = { session, ids: ['shape:a'], hash: 'a'.repeat(16) }
  const shaped = { ...draft_empty, text: 'Look', selection, preview: 'data:image/png;base64,AA' }
  expect(draft_filmed(shaped, video)).toEqual({
    ...draft_empty,
    text: 'Look',
    selection: undefined,
    preview: undefined,
    video,
  })
  const pending = send_prepare('Sending')
  expect(draft_filmed({ ...draft_empty, pending }, video)).toBeNull()
  expect(draft_filmed({ ...draft_empty, pending, aside: true }, video)).toMatchObject({ video })
})

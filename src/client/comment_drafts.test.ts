import { expect, test } from 'bun:test'
import { selection_count_max } from '../shared/chat_selection'
import { comments_parse, comments_text } from '../shared/shape_comments'
import { Prng } from '../simulation/prng'
import {
  comment_index,
  comment_write,
  comments_fit,
  comments_live,
  drafts_empty,
  drafts_parse,
  drafts_reconciled,
  drafts_sent,
  markers_place,
  pinned_max,
  refusal_full,
  refusal_shapes,
  type Drafts,
} from './comment_drafts'

let keys = 0

function written(drafts: Drafts, ids: string[], text: string, key = `k${(keys += 1)}`): Drafts {
  const result = comment_write(drafts, key, ids, text)

  if (!result.ok) throw Error(result.message)

  return result.drafts
}

const plain = (drafts: Drafts) => drafts.comments.map(({ ids, text }) => ({ ids, text }))

test('a comment is written, changed by its key, and removed when emptied', () => {
  let drafts = written(drafts_empty, ['shape:b', 'shape:a'], ' Bolder\nplease ', 'one')
  expect(plain(drafts)).toEqual([{ ids: ['shape:a', 'shape:b'], text: 'Bolder please' }])
  drafts = written(drafts, ['shape:c'], 'Remove', 'two')

  // A comment already made keeps its shapes, whatever is selected when it is changed.
  drafts = written(drafts, ['shape:z'], 'Much bolder', 'one')
  expect(plain(drafts)).toEqual([
    { ids: ['shape:a', 'shape:b'], text: 'Much bolder' },
    { ids: ['shape:c'], text: 'Remove' },
  ])
  expect(comment_index(drafts.comments, ['shape:c'])).toBe(1)
  expect(comment_index(drafts.comments, ['shape:a'])).toBe(-1)
  drafts = written(drafts, [], '  ', 'one')
  expect(plain(drafts)).toEqual([{ ids: ['shape:c'], text: 'Remove' }])

  // Emptying a comment that was never written changes nothing.
  expect(written(drafts, ['shape:z'], '', 'never')).toEqual(drafts)
})

test('ordered comments keep touch order across edits, persistence, and shrinking shapes', () => {
  const made = comment_write(
    drafts_empty,
    'ord',
    ['shape:c', 'shape:a', 'shape:b', 'shape:a'],
    'Move in order',
    true,
  )
  expect(made.ok).toBe(true)

  if (!made.ok) return

  expect(made.drafts.comments).toEqual([
    { key: 'ord', ids: ['shape:c', 'shape:a', 'shape:b'], text: 'Move in order', ordered: true },
  ])
  expect(comment_index(made.drafts.comments, ['shape:a', 'shape:b', 'shape:c'])).toBe(0)
  expect(drafts_parse(JSON.stringify(made.drafts))).toEqual(made.drafts)

  // Editing text keeps order; shrinking to one shape drops ordered so the comment stays valid.
  const edited = comment_write(made.drafts, 'ord', ['shape:z'], 'Still ordered')
  expect(edited.ok).toBe(true)

  if (!edited.ok) return

  expect(edited.drafts.comments[0]).toEqual({
    key: 'ord',
    ids: ['shape:c', 'shape:a', 'shape:b'],
    text: 'Still ordered',
    ordered: true,
  })
  expect(comments_live(edited.drafts, (id) => id !== 'shape:a')).toEqual([
    { key: 'ord', ids: ['shape:c', 'shape:b'], text: 'Still ordered', ordered: true },
  ])
  expect(comments_live(edited.drafts, (id) => id === 'shape:c')).toEqual([
    { key: 'ord', ids: ['shape:c'], text: 'Still ordered' },
  ])
})

test('more shapes than a message selects are refused, and nothing is changed', () => {
  const many = Array.from({ length: selection_count_max + 1 }, (_, i) => `shape:s${i}`)
  expect(comment_write(drafts_empty, 'k', many, 'All')).toEqual({
    ok: false,
    message: refusal_shapes,
  })
  expect(comment_write(drafts_empty, 'k', [], 'None')).toEqual({
    ok: false,
    message: refusal_shapes,
  })
  let drafts = drafts_empty

  for (let i = 0; i < pinned_max; i++) drafts = written(drafts, [`shape:s${i}`], 'x')

  expect(comment_write(drafts, 'more', ['shape:more'], 'x')).toEqual({
    ok: false,
    message: refusal_full,
  })

  // One message holds sixteen comments, sixteen shapes, and a note's length of words.
  const sixteen = drafts.comments.slice(0, selection_count_max)
  expect(comments_fit(sixteen)).toBe(true)
  expect(comments_fit(drafts.comments.slice(0, selection_count_max + 1))).toBe(false)
  const wordy = sixteen.slice(0, 10).map((comment) => ({ ...comment, text: 'w'.repeat(400) }))
  expect(comments_fit(wordy.slice(0, 9))).toBe(true)
  expect(comments_fit(wordy)).toBe(false)
})

test('comments follow their shapes: gone shapes are left out, and come back with them', () => {
  let drafts = written(drafts_empty, ['shape:a', 'shape:b'], 'Both', 'both')
  drafts = written(drafts, ['shape:a'], 'One', 'one')
  const without = (gone: string[]) =>
    comments_live(drafts, (id) => !gone.includes(id)).map(({ key, ids }) => ({ key, ids }))
  expect(without([])).toEqual([
    { key: 'both', ids: ['shape:a', 'shape:b'] },
    { key: 'one', ids: ['shape:a'] },
  ])

  // Two that come to be about the same shape stay two, each with its own key.
  expect(without(['shape:b'])).toEqual([
    { key: 'both', ids: ['shape:a'] },
    { key: 'one', ids: ['shape:a'] },
  ])
  expect(without(['shape:a'])).toEqual([{ key: 'both', ids: ['shape:b'] }])
  expect(without(['shape:a', 'shape:b'])).toEqual([])
  expect(written(drafts, [], '', 'one').comments.map((comment) => comment.key)).toEqual(['both'])
})

test('comments handed to a request are let go only when that request is held', () => {
  let drafts = written(drafts_empty, ['shape:a'], 'x', 'sent')
  drafts = written(drafts, ['shape:b'], 'y', 'kept')
  drafts = { ...drafts, sending: { request: 'r1', keys: ['sent'] } }
  const left = { comments: [drafts.comments[1]!], sending: null }
  expect(drafts_sent(drafts)).toEqual(left)
  expect(drafts_reconciled(drafts, 'r1', null)).toEqual(left)
  expect(drafts_reconciled(drafts, null, ['r0', 'r1'])).toEqual(left)
  expect(drafts_reconciled(drafts, 'r2', null)).toEqual(drafts)
  expect(drafts_reconciled(drafts, null, ['r0'])).toEqual({ ...drafts, sending: null })
  const idle = { ...drafts, sending: null }
  expect(drafts_reconciled(idle, 'r1', ['r1'])).toBe(idle)
})

test('what this device stored is read back, and anything else is no comments', () => {
  const made = written(drafts_empty, ['shape:a'], 'x', 'k1')
  const drafts = { ...made, sending: { request: 'r1', keys: ['k1'] } }
  expect(drafts_parse(JSON.stringify(drafts))).toEqual(drafts)

  for (const raw of [
    null,
    '',
    '{',
    'null',
    '[]',
    '{"comments":[{"ids":["shape:a"],"text":"x"}]}',
    '{"comments":[{"key":"a b","ids":["shape:a"],"text":"x"}]}',
    '{"comments":[{"key":"k","ids":["shape:a"],"text":" padded "}]}',
    '{"comments":[{"key":"k","ids":["circle"],"text":"x"}]}',
    '{"comments":[{"key":"k","ids":["shape:a"],"text":"x"}],"sending":"r1"}',
    '{"comments":[{"key":"k","ids":["shape:a"],"text":"x"},' +
      '{"key":"k","ids":["shape:b"],"text":"y"}]}',
    `{"comments":[],"pad":"${'x'.repeat(300_000)}"}`,
  ]) {
    expect(drafts_parse(raw)).toEqual(drafts_empty)
  }
})

// Replay one seed with `SEED=<seed> SEEDS=1 bun test comment_drafts`.
test('seeded: whatever is written is kept bounded, keyed once, and read back the same', () => {
  const seeds_count = Number(process.env.SEEDS ?? 60)
  const seed_first = Number(process.env.SEED ?? 1)
  let refused = 0

  for (let seed = seed_first; seed < seed_first + seeds_count; seed++) {
    const prng = new Prng(seed)
    let drafts = drafts_empty

    for (let step = 0; step < 100; step++) {
      const ids = Array.from({ length: prng.between(0, 18) }, () => `shape:s${prng.below(40)}`)
      const text = prng.chance(0.15) ? '' : 'w'.repeat(prng.between(1, 500))
      const result = comment_write(drafts, `k${prng.below(90)}`, ids, text)

      if (result.ok) drafts = result.drafts
      else refused += 1

      expect(drafts.comments.length).toBeLessThanOrEqual(pinned_max)
      const keys = drafts.comments.map((comment) => comment.key)
      expect(new Set(keys).size, `seed ${seed}`).toBe(keys.length)
      expect(drafts_parse(JSON.stringify(drafts))).toEqual(drafts)

      // Whatever part is in sight and fits is one message that reads back as itself.
      const live = comments_live(drafts, (id) => Number(id.slice(7)) % 3 > 0).slice(0, 5)

      if (live.length > 0 && comments_fit(live)) {
        const bare = live.map(({ ids: shapes, text: words }) => ({ ids: shapes, text: words }))
        expect(comments_parse(comments_text(live)), `seed ${seed}`).toEqual(bare)
      }
    }
  }

  if (process.env.SEED === undefined) expect(refused).toBeGreaterThan(seeds_count)
})

test('markers stay whole in the pane and never lie on one another', () => {
  const pane = { w: 400, h: 300 }
  expect(markers_place([{ x: 100, y: 50 }], 28, pane)).toEqual([{ x: 100, y: 50 }])

  // Out past the edges, a marker is held at the edge; far outside, it is not shown.
  expect(markers_place([{ x: 395, y: -10 }, { x: 900, y: 50 }, null], 28, pane)).toEqual([
    { x: 372, y: 0 },
    null,
    null,
  ])

  // Three at one corner step down in the order given.
  const corner = { x: 100, y: 50 }
  expect(markers_place([corner, corner, { x: 110, y: 60 }], 28, pane)).toEqual([
    { x: 100, y: 50 },
    { x: 100, y: 82 },
    { x: 110, y: 114 },
  ])
  const prng = new Prng(11)

  for (let round = 0; round < 300; round++) {
    const corners = Array.from({ length: prng.between(1, 17) }, () => ({
      x: prng.between(-80, 480),
      y: prng.between(-80, 380),
    }))
    const placed = markers_place(corners, 28, pane).filter((point) => point !== null)

    for (const [index, a] of placed.entries()) {
      expect(a.x >= 0 && a.x <= pane.w - 28 && a.y >= 0).toBe(true)

      for (const b of placed.slice(index + 1)) {
        expect(Math.abs(a.x - b.x) >= 28 || Math.abs(a.y - b.y) >= 28, `round ${round}`).toBe(true)
      }
    }
  }
})

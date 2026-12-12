import { expect, test } from 'bun:test'
import { Prng } from '../simulation/prng'
import { request_text_valid } from './whiteboard'
import {
  comment_length_max,
  comment_text_clean,
  comment_valid,
  comments_header,
  comments_ids,
  comments_max,
  comments_parse,
  comments_text,
  type ShapeComment,
} from './shape_comments'

test('comments are written as one message and read back the same', () => {
  const comments = [
    { ids: ['shape:a', 'shape:b'], text: 'Make this bolder' },
    { ids: ['shape:c'], text: 'Remove [this] one. 2. [shape:x] not a line' },
  ]
  const text = comments_text(comments)
  expect(text).toBe(
    'Comments on shapes:\n' +
      '1. [shape:a shape:b] Make this bolder\n' +
      '2. [shape:c] Remove [this] one. 2. [shape:x] not a line',
  )
  expect(comments_parse(text)).toEqual(comments)
  expect(comments_ids(comments)).toEqual(['shape:a', 'shape:b', 'shape:c'])
})

test('a comment is cleaned to one line a message may hold', () => {
  expect(comment_text_clean('  two\nlines\tand   spaces \u0000\u0007 ')).toBe(
    'two lines and spaces',
  )
  expect(comment_text_clean('\n \t')).toBe('')
  const long = comment_text_clean('é'.repeat(comment_length_max + 50))
  expect([...long].length).toBe(comment_length_max)

  // A lone surrogate, as a cut emoji leaves, is not sent.
  expect(comment_text_clean('ok \ud83d')).toBe('ok')
  expect(comment_text_clean('fine 😀')).toBe('fine 😀')
})

test('words that only resemble comments stay words', () => {
  const line = '1. [shape:a] Bolder'

  for (const text of [
    '',
    comments_header,
    line,
    `${comments_header}\n`,
    `${comments_header}\n2. [shape:a] Bolder`,
    `${comments_header}\n${line}\n`,
    `${comments_header}\n${line}\n3. [shape:b] Skipped a number`,
    `${comments_header}\n1. [shape:b shape:a] Out of order`,
    `${comments_header}\n1. [shape:a shape:a] Twice`,
    `${comments_header}\n1. [circle] Not a shape`,
    `${comments_header}\n1. [shape:a]  Two spaces`,
    `${comments_header}\n1. [shape:a] Trailing space `,
    `${comments_header} \n${line}`,
    `Note\n${comments_header}\n${line}`,
  ]) {
    expect(comments_parse(text)).toBeNull()
  }

  expect(comment_valid({ ids: ['shape:a'], text: '' })).toBe(false)
  expect(comment_valid({ ids: [], text: 'x' })).toBe(false)
  expect(comment_valid({ ids: ['shape:a'], text: 'two\nlines' })).toBe(false)
  expect(comment_valid(null)).toBe(false)
})

// Replay one seed with `SEED=<seed> SEEDS=1 bun test shape_comments`.
test('seeded: comments round-trip, and text is parsed only if written back the same', () => {
  const seeds_count = Number(process.env.SEEDS ?? 300)
  const seed_first = Number(process.env.SEED ?? 1)
  const alphabet = [
    'a', 'Z', '9', ' ', '  ', '\n', '[', ']', '.', '1. ', ' -> ', 'shape:', 'é', '😀', '\t',
  ]

  for (let seed = seed_first; seed < seed_first + seeds_count; seed++) {
    const prng = new Prng(seed)
    const comments: ShapeComment[] = []

    for (let n = prng.between(1, comments_max); n > 0; n--) {
      const ids = new Set<string>()

      for (let i = prng.between(1, 5); i > 0; i--) ids.add(`shape:s${prng.below(30)}`)

      let raw = 'x'

      for (let i = prng.below(40); i > 0; i--) raw += alphabet[prng.below(alphabet.length)]

      const list = [...ids]
      const ordered = list.length >= 2 && prng.chance(0.4)
      comments.push(
        ordered
          ? { ids: list, text: comment_text_clean(raw), ordered: true }
          : { ids: list.sort(), text: comment_text_clean(raw) },
      )
    }

    const text = comments_text(comments)
    expect(request_text_valid(text)).toBe(true)
    expect(comments_parse(text), `seed ${seed}`).toEqual(comments)

    // The same message, damaged at one place: read as comments only if it still is exact.
    const at = prng.below(text.length)
    const damaged = text.slice(0, at) + alphabet[prng.below(alphabet.length)] + text.slice(at + 1)
    const parsed = comments_parse(damaged)

    if (parsed !== null) expect(comments_text(parsed), `seed ${seed}`).toBe(damaged)
  }
})

test('a comment about one block may name a line, and is read back the same', () => {
  const comments: ShapeComment[] = [
    { ids: ['shape:d'], text: 'Where a request finds its agent', line: 144 },
    { ids: ['shape:a', 'shape:b'], text: 'The drawing' },
  ]
  const text = comments_text(comments)
  expect(text).toBe(
    'Comments on shapes:\n' +
      '1. [shape:d @144] Where a request finds its agent\n' +
      '2. [shape:a shape:b] The drawing',
  )
  expect(comments_parse(text)).toEqual(comments)
  expect(comments_ids(comments)).toEqual(['shape:a', 'shape:b', 'shape:d'])
})

test('a line is whole, in bounds, written one way, and of one shape alone', () => {
  const read = (named: string) => comments_parse(`${comments_header}\n1. [${named}] Here`)
  expect(read('shape:a @1')).toEqual([{ ids: ['shape:a'], text: 'Here', line: 1 }])
  expect(read('shape:a @9999999')).toEqual([{ ids: ['shape:a'], text: 'Here', line: 9_999_999 }])

  for (const named of [
    'shape:a @0',
    'shape:a @014',
    'shape:a @10000000',
    'shape:a @1-4',
    'shape:a @1 @2',
    'shape:a shape:b @3',
    '@3',
    'shape:a @3 shape:b',
    'shape:a  @3',
  ]) {
    expect(read(named)).toBeNull()
  }

  expect(comment_valid({ ids: ['shape:a'], text: 'x', line: 1.5 })).toBe(false)
  expect(comment_valid({ ids: ['shape:a'], text: 'x', line: 0 })).toBe(false)
  expect(comment_valid({ ids: ['shape:a', 'shape:b'], text: 'x', line: 2 })).toBe(false)
  expect(comment_valid({ ids: ['shape:a'], text: 'x', line: 2 })).toBe(true)
})

test('ordered comments keep touch order and round-trip with arrows', () => {
  const comments: ShapeComment[] = [
    { ids: ['shape:b', 'shape:a'], text: 'Move this over here', ordered: true },
    { ids: ['shape:c', 'shape:a', 'shape:b'], text: 'Flow through these', ordered: true },
    { ids: ['shape:a', 'shape:b'], text: 'Unordered pair' },
  ]
  const text = comments_text(comments)
  expect(text).toBe(
    'Comments on shapes:\n' +
      '1. [shape:b -> shape:a] Move this over here\n' +
      '2. [shape:c -> shape:a -> shape:b] Flow through these\n' +
      '3. [shape:a shape:b] Unordered pair',
  )
  expect(comments_parse(text)).toEqual(comments)
  expect(comments_ids(comments)).toEqual(['shape:a', 'shape:b', 'shape:c'])
})

test('invalid ordered comments are rejected', () => {
  const read = (named: string) => comments_parse(`${comments_header}\n1. [${named}] Here`)

  for (const named of [
    'shape:a -> shape:a',
    'shape:a -> ',
    ' -> shape:a',
    'shape:a -> shape:b @3',
    'shape:a ->  shape:b',
    'shape:a shape:b -> shape:c',
    'shape:a -> shape:b shape:c',
  ]) {
    expect(read(named)).toBeNull()
  }

  expect(comment_valid({ ids: ['shape:a'], text: 'x', ordered: true })).toBe(false)
  expect(comment_valid({ ids: ['shape:a', 'shape:a'], text: 'x', ordered: true })).toBe(false)
  expect(comment_valid({ ids: ['shape:b', 'shape:a'], text: 'x', ordered: false })).toBe(false)
  expect(comment_valid({ ids: ['shape:b', 'shape:a'], text: 'x', ordered: true })).toBe(true)
})

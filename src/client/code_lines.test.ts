// Code painted line by line on a board block. Goal: the lines always join back to exactly the
// text, a string or comment that runs over lines keeps its kind on each, and every language a
// block may name is one the tokenizer colours.

import { expect, test } from 'bun:test'
import { block_languages, block_stored_bytes_max } from '../shared/board_block'
import { code_length_max, code_tokens } from './chat_code'
import { code_lines, rich_lines } from './code_lines'

const joined = (text: string, language: string | null) =>
  code_lines(text, language)
    .map((line) => line.map((token) => token.text).join(''))
    .join('\n')

test('lines join back to exactly the text, one for each line of it', () => {
  const samples = [
    '',
    '\n',
    'const a = 1',
    'const a = 1\n',
    '\n\nconst a = `x\n\n${b}`\n/* one\n   two */ return\n',
    '"""doc\nstring"""\nx = 1  # note\n',
  ]

  for (const text of samples) {
    for (const language of ['ts', 'py', null, 'cobol']) {
      expect(joined(text, language)).toBe(text)
      expect(code_lines(text, language).length).toBe(text.split('\n').length)
    }
  }
})

test('a comment or string over several lines keeps its kind on each', () => {
  const lines = code_lines('a /* one\n\n  two */ b\nconst s = `x\n  y`', 'ts')
  expect(lines).toEqual([
    [
      { kind: 'plain', text: 'a ' },
      { kind: 'comment', text: '/* one' },
    ],
    [],
    [
      { kind: 'comment', text: '  two */' },
      { kind: 'plain', text: ' b' },
    ],
    [
      { kind: 'keyword', text: 'const' },
      { kind: 'plain', text: ' s = ' },
      { kind: 'string', text: '`x' },
    ],
    [{ kind: 'string', text: '  y`' }],
  ])
})

test('seeded random code joins back in every language a block may name', () => {
  const pieces = 'const |"a|\'|`|\n|/*|*/|// x|# y|1.5| |true|"""'.split('|')
  let seed = 20261204
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)

  for (const language of block_languages) {
    for (let round = 0; round < 40; round += 1) {
      const text = Array.from({ length: 30 }, () => pieces[next() % pieces.length]).join('')
      expect(joined(text, language)).toBe(text)
    }
  }
})

test('every language a block may name is coloured, and the largest block is too', () => {
  for (const language of block_languages) {
    expect(code_tokens('x = 1', language).some((token) => token.kind === 'literal')).toBe(true)
  }

  // A block is longer than a chat message may be: it is coloured to its own bound, on every
  // line, and the chat's bound is as it was.
  const line = 'const total = count + 1 // sum'
  const long = Array.from({ length: 1000 }, () => line).join('\n')
  expect(long.length).toBeGreaterThan(code_length_max)
  expect(long.length).toBeLessThan(block_stored_bytes_max)
  expect(code_tokens(long, 'ts')).toEqual([{ kind: 'plain', text: long }])
  const lines = code_lines(long, 'ts')
  expect(lines.length).toBe(1000)
  expect(lines.at(-1)).toEqual(code_lines(line, 'ts')[0]!)
  expect(lines.at(-1)!.map((token) => token.kind)).toContain('comment')

  // Past a block's own bound the words are still all there, as ink.
  const past = `${long}\n${'x'.repeat(block_stored_bytes_max)}`
  expect(code_lines(past, 'ts').flat().length).toBe(1001)
})

test('only paragraphs of plain words are painted', () => {
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
  expect(rich_lines({ type: 'doc', content: [paragraph('a'), { type: 'paragraph' }] })).toEqual([
    'a',
    '',
  ])
  expect(
    rich_lines({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a', marks: [] }] }],
    }),
  ).toEqual(['a'])

  const bold = { type: 'text', text: 'b', marks: [{ type: 'bold' }] }

  for (const rich of [
    null,
    'text',
    {},
    { type: 'doc', content: [] },
    { type: 'doc', content: [{ type: 'bulletList', content: [] }] },
    { type: 'doc', content: [{ type: 'paragraph', content: [bold] }] },
    { type: 'doc', content: [{ type: 'paragraph', content: 'a' }] },
  ]) {
    expect(rich_lines(rich)).toBeNull()
  }
})

import { expect, test } from 'bun:test'
import { answer_pinned, status_focus, status_focused } from './agent_marks'
import { comments_text } from './shape_comments'

const comments = [
  { ids: ['shape:a', 'shape:b'], text: 'These overlap' },
  { ids: ['shape:c'], text: 'Too small to read' },
]

test('an answer pins the comments it ends with, after any other words', () => {
  const block = comments_text(comments)
  expect(answer_pinned(block)).toEqual({ lead: '', comments })
  expect(answer_pinned(`Two things.\n\nMore.\n\n${block}`)).toEqual({
    lead: 'Two things.\n\nMore.',
    comments,
  })

  // Anything else is words: a block not at the end, not after an empty line, or not exact.
  for (const text of [
    'Two things.',
    `${block}\n\nAfterwards.`,
    `Two things.\n${block}`,
    `\n\n${block}`,
    `Two things.\n\n${block}\n`,
    `Two things.\n\nComments on shapes:\n1. [circle] No such name`,
    `Two things.\n\nComments on shapes:\n2. [shape:a] Wrong number`,
  ]) {
    expect(answer_pinned(text)).toBeNull()
  }
})

test('a status line names the shapes being worked on at its end, or none', () => {
  expect(status_focus('Redrawing the header [shape:a shape:b]')).toEqual({
    text: 'Redrawing the header',
    ids: ['shape:a', 'shape:b'],
  })
  expect(status_focus('[shape:a]')).toEqual({ text: '', ids: ['shape:a'] })

  for (const status of [
    'Redrawing the header',
    'Reading [shape:a] now',
    'Reading [circle]',
    'Reading [shape:a shape:a]',
    'Reading [shape:a  shape:b]',
    `Reading [${Array.from({ length: 17 }, (_, n) => `shape:s${n}`).join(' ')}]`,
  ]) {
    expect(status_focus(status)).toEqual({ text: status, ids: [] })
  }
})

test('a status line is written to be read back the same, or refused', () => {
  expect(status_focused(' Redrawing ', ['shape:a'])).toBe('Redrawing [shape:a]')
  expect(status_focused('', ['shape:a', 'shape:b'])).toBe('[shape:a shape:b]')
  expect(status_focused('Reading', ['circle'])).toBeNull()
  expect(status_focused('Reading', ['shape:a', 'shape:a'])).toBeNull()
  expect(status_focused('x'.repeat(280), ['shape:a'])).toBeNull()
  expect(status_focused('Reading [shape:z]', ['shape:a'])).toBe('Reading [shape:z] [shape:a]')
})

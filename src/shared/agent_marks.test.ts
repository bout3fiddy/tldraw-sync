import { expect, test } from 'bun:test'
import {
  answer_pinned,
  answer_titled,
  draft_untitled,
  status_focus,
  status_focused,
  title_length_max,
} from './agent_marks'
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

test('an answer names what was asked on its first line, and is read without it', () => {
  expect(answer_titled('Title: Home work tracker\n\nBuilt it.')).toEqual({
    title: 'Home work tracker',
    body: 'Built it.',
  })
  expect(answer_titled('\nTitle:   Spaced out  \nDone.')).toEqual({
    title: 'Spaced out',
    body: 'Done.',
  })

  // With comments pinned at the end, they stay the answer's own.
  const block = comments_text(comments)
  const pinned = answer_titled(`Title: Fix overlaps\n\nMoved them.\n\n${block}`)
  expect(pinned.title).toBe('Fix overlaps')
  expect(answer_pinned(pinned.body)).toEqual({ lead: 'Moved them.', comments })

  // Anything else is words, kept whole: no title, a title alone, one too long, one not first.
  const long = `Title: ${'w'.repeat(title_length_max + 1)}\nDone.`

  for (const text of ['Built it.', 'Title: Only this', 'Title:\nDone.', long, 'Hi\nTitle: X']) {
    expect(answer_titled(text)).toEqual({ title: null, body: text })
  }
})

test('an answer being written shows no title line, even one not yet ended', () => {
  expect(draft_untitled('Title: Home wo')).toBe('')
  expect(draft_untitled('Title: Home work tracker\n\nBuilt')).toBe('Built')
  expect(draft_untitled('Built it')).toBe('Built it')

  // A first line too long to be a title is the answer's own.
  const long = `Title: ${'w'.repeat(title_length_max + 1)}`
  expect(draft_untitled(long)).toBe(long)
  expect(draft_untitled(`${long}\nMore`)).toBe(`${long}\nMore`)
})

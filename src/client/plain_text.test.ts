// The words a box of plain text holds, read from the nodes WebKit and Chromium leave in it:
// recorded from both, typing, pasting and breaking lines. Goal: the words are what the person
// sees, with no line break the browser added only to hold the caret.

import { expect, test } from 'bun:test'
import { plain_text_read } from './plain_text'

// Only what the reading looks at: a node's name, its text, and what it holds.
type Fake = { nodeName: string; nodeValue: string | null; childNodes: Fake[] }

const nodes = (children: (Fake | string)[]): Fake[] =>
  children.map((child) =>
    typeof child === 'string' ? { nodeName: '#text', nodeValue: child, childNodes: [] } : child,
  )
const br: Fake = { nodeName: 'BR', nodeValue: null, childNodes: [] }
const div = (...children: (Fake | string)[]): Fake => ({
  nodeName: 'DIV',
  nodeValue: null,
  childNodes: nodes(children),
})
const box = (...children: (Fake | string)[]) =>
  plain_text_read({ childNodes: nodes(children) } as unknown as Node)

test('an empty box, or one emptied, holds no words', () => {
  expect(box()).toBe('')
  expect(box(br)).toBe('')
})

test('the line break that holds the caret on an empty last line is not a word', () => {
  // Shift and Return after "d": the browser adds a second break so the new line is drawn.
  expect(box('d', '\n', '\n')).toBe('d\n')
  expect(box('d\n\n')).toBe('d\n')
  expect(box('d', '\n', 'x')).toBe('d\nx')
  // Backspace from there: the browser holds the line with a break element instead.
  expect(box('d', '\n', br)).toBe('d\n')
  expect(box('d', br)).toBe('d')
})

test('a line the browser begins as a block of its own is a line', () => {
  expect(box('  筆 📝', div('r and d?  '))).toBe('  筆 📝\nr and d?  ')
  expect(box('a', div(br), div('b'))).toBe('a\n\nb')
  expect(box('one', div(br))).toBe('one\n')
  expect(box(div('one'))).toBe('one')
  expect(box('ab  Pasted', div('text'))).toBe('ab  Pasted\ntext')
})

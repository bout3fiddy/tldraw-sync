// What a board is about: the line its agents keep, read from its AGENTS.md, and the pages
// that stand in for it; and what a page accepts of them from the network.

import { expect, test } from 'bun:test'
import {
  about_none,
  about_of,
  about_pages_max,
  about_valid,
  about_words,
  board_about,
  pages_words,
} from './board_about'

test('the line after About: is what the board is about, one short line', () => {
  const words = '# Board UX\n\nAbout: **How** the board looks and feels.\nMore.\nAbout: second'
  expect(about_of(words)).toBe('How the board looks and feels.')
  expect(about_of('# Board\n\nabout:   the docs  ')).toBe('the docs')
  expect(about_of('# Board\n\nWhat this board is for.\nAbout:\nNot this')).toBe('')
  expect(about_of('Talk About: nothing')).toBe('')
  expect(about_of(`About: ${'long '.repeat(200)}`).length).toBeLessThan(200)
})

test('a board without the line is told by its pages, a few by name', () => {
  const names = ['Home Page', 'Choosing  the model', 'Voice', 'Phone', 'Fifth', 'Sixth']
  const told = board_about('', names)
  expect(told.pages).toBe(6)
  expect(told.page_names).toHaveLength(about_pages_max)
  expect(told.page_names[1]).toBe('Choosing the model')
  expect(about_words(told)).toBe('Home Page, Choosing the model, Voice, Phone and 2 more')
  expect(about_words(board_about('', ['Plans']))).toBe('Plans')
  expect(about_words(board_about('The docs.', names))).toBe('The docs.')
  expect(about_words(about_none)).toBe('')
  expect([0, 1, 4].map(pages_words)).toEqual(['', '1 page', '4 pages'])
})

test('what a page is sent is checked whole', () => {
  const good = board_about('The docs.', ['One', 'Two'])
  expect(about_valid(good)).toBe(true)
  expect(about_valid(about_none)).toBe(true)
  expect(about_valid({ ...good, about: 'two\nlines' })).toBe(false)
  expect(about_valid({ ...good, pages: 1 })).toBe(false)
  expect(about_valid({ ...good, page_names: ['  spaced '] })).toBe(false)
  expect(about_valid({ ...good, pages: -1 })).toBe(false)
  expect(about_valid({ id: 'x' })).toBe(false)
  expect(about_valid(null)).toBe(false)
})

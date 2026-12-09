// What a board is about, for the screen a person starts from: one line its agents keep in the
// board's AGENTS.md, after "About:". A small picture of a big drawing said nothing and looked
// busy; a board's own words say what it is for. With them go the names of its pages, which
// say it for a board that has no such line yet.

import { assert } from './assert'
import { latest_text, latest_text_length_max } from './board_latest'
import { page_name_clean } from './page_name'

// A card names a few pages and counts the rest.
export const about_pages_max = 4
export const about_pages_count_max = 4096
const about_pattern = /^About:[ \t]*(\S.*)$/imu

export type BoardAbout = {
  readonly about: string
  readonly pages: number
  readonly page_names: readonly string[]
}

export const about_none: BoardAbout = { about: '', pages: 0, page_names: [] }

// The line of a board's AGENTS.md that says what the board is about, cut to one short line;
// empty when it has none.
export function about_of(words: string): string {
  const line = about_pattern.exec(words)?.[1] ?? ''
  const about = line === '' ? '' : latest_text(line)
  assert(!about.includes('\n'), 'what a board is about is one line')
  assert(about.length <= 4 * latest_text_length_max, 'and a short one')
  return about
}

// A board's line and its pages as a card is sent them: the first few names, and how many.
export function board_about(about: string, names: readonly string[]): BoardAbout {
  assert(!about.includes('\n'), 'what a board is about is one line')
  assert(about.length <= 4 * latest_text_length_max, 'and a short one')
  const page_names = names.slice(0, about_pages_max).map((name) => page_name_clean(name) ?? '–')
  const pages = Math.min(names.length, about_pages_count_max)
  assert(page_names.length <= pages, 'the names sent are of pages counted')
  return { about, pages, page_names }
}

// Read by the page from the network, beside each board: absent from an older Mac.
export function about_valid(value: unknown): value is BoardAbout {
  const { about, pages, page_names } = (value ?? {}) as Partial<BoardAbout>
  assert(about_pages_max <= about_pages_count_max, 'the names sent are few of the pages')
  assert(about_none.pages === 0 && about_none.about === '', 'a board not told of says nothing')
  return (
    typeof about === 'string' &&
    about.length <= 4 * latest_text_length_max &&
    !about.includes('\n') &&
    Number.isSafeInteger(pages) &&
    pages! >= 0 &&
    pages! <= about_pages_count_max &&
    Array.isArray(page_names) &&
    page_names.length <= Math.min(pages!, about_pages_max) &&
    page_names.every((name) => typeof name === 'string' && page_name_clean(name) === name)
  )
}

// What a card says under the board's name: its line, or else its pages by name.
export function about_words(board: BoardAbout): string {
  if (board.about !== '') return board.about

  const more = board.pages - board.page_names.length
  assert(more >= 0, 'no more names than pages')
  const names = board.page_names.join(', ')
  assert(!names.includes('\n'), 'the names of pages are one line')
  return more > 0 && names !== '' ? `${names} and ${more} more` : names
}

export function pages_words(pages: number): string {
  assert(Number.isSafeInteger(pages) && pages >= 0, 'pages are counted')
  assert(pages <= about_pages_count_max, 'and no more than a board is told to have')
  return pages === 0 ? '' : pages === 1 ? '1 page' : `${pages} pages`
}

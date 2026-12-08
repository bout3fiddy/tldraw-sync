// A page's name, given by the person or an agent and seen on every screen: a few words on one
// line, such as "Login flow". A page nobody has named is called by its number.

import { assert } from './assert'

export const page_name_length_max = 60

// tldraw's own limit: a board holds no more pages than its editor will make.
export const pages_max = 40

// The name as kept: one line, its spaces run together, at most `page_name_length_max`
// characters. Null when nothing is left.
export function page_name_clean(text: string): string | null {
  const clean = Array.from(text.replace(/\s+/g, ' ').trim())
    .slice(0, page_name_length_max)
    .join('')
    .trim()

  if (clean.length === 0) return null

  assert(Array.from(clean).length <= page_name_length_max, 'a kept name is bounded')
  return clean
}

// The name tldraw gives the first page, and the board each new page, until it is named.
export const page_name_numbered = (name: string) => /^Page \d{1,3}$/.test(name)

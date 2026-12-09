// Where the pen is when it is on no board: Home, where the app opens, or its Settings. Both are
// at the pen's own address, so a saved icon opens on Home, and Settings is told apart by a word
// in the query, which every way to this Mac carries as it is.

import { createContext } from 'react'
import { assert } from '../shared/assert'
import { path_draw } from '../shared/constants'

export type Screen = 'board' | 'home' | 'settings'

export const path_home = path_draw
export const path_settings = `${path_draw}?at=settings`

// Whether an address of the pen's own names Settings. Any other query, as a pairing code, is
// left as it is and names Home.
export function settings_named(search: string): boolean {
  assert(search === '' || search.startsWith('?'), 'a query begins with its mark')
  return new URLSearchParams(search).get('at') === 'settings'
}

// The pen's own address for Home or Settings, keeping whatever else the query holds: a pairing
// code stays in the address while its page is open (main.tsx).
export function place_path(to: 'home' | 'settings', search: string): string {
  assert(search === '' || search.startsWith('?'), 'a query begins with its mark')
  const query = new URLSearchParams(search)

  if (to === 'settings') query.set('at', 'settings')
  else query.delete('at')

  const kept = query.toString()
  return kept === '' ? path_draw : `${path_draw}?${kept}`
}

// The place within Home where the list of boards goes on a narrow screen: Home gives the
// element, and the shell puts the list in it.
export const RailSlotContext = createContext<(element: HTMLElement | null) => void>(() => {})

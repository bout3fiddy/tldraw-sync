// What the rows of Home share: how a row opens its board or goes to a place, and an agent's
// colour there.

import type { MouseEvent } from 'react'
import { board_draw_path } from '../shared/board_session'
import { agent_colors } from './agent_color'
import { place_path, type Place } from './home_place'

// A link a plain click follows here, and a modifier click in a tab of its own, as in the list.
function link(href: string, go: () => void) {
  return {
    href,
    draggable: false,
    onClick: (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

      if (event.altKey) return

      event.preventDefault()
      go()
    },
  }
}

// A row that opens a board.
export const opens = (id: string, onChoose: (id: string) => void) =>
  link(board_draw_path(id), () => onChoose(id))

// A row that goes to a place on no board: a project's page.
export const goes = (to: Place, onGo: (to: Place) => void) =>
  link(place_path(to, ''), () => onGo(to))

// An agent's colour here, where boards meet: by its name alone, since on each board its colour
// goes by the order its agents joined, which no two boards share.
export function who_color(who: string | null): string {
  let sum = 0

  for (const letter of who ?? '') sum = (sum * 31 + letter.charCodeAt(0)) % 997

  return agent_colors[sum % agent_colors.length]!
}

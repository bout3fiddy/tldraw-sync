// What the rows of Home share: how a row opens its board, and an agent's colour there.

import type { MouseEvent } from 'react'
import { board_draw_path } from '../shared/board_session'
import { agent_colors } from './agent_color'

// A plain click opens the board here; a modifier click, in a tab of its own, as in the list.
export function opens(id: string, onChoose: (id: string) => void) {
  return {
    href: board_draw_path(id),
    draggable: false,
    onClick: (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

      if (event.altKey) return

      event.preventDefault()
      onChoose(id)
    },
  }
}

// An agent's colour here, where boards meet: by its name alone, since on each board its colour
// goes by the order its agents joined, which no two boards share.
export function who_color(who: string | null): string {
  let sum = 0

  for (const letter of who ?? '') sum = (sum * 31 + letter.charCodeAt(0)) % 997

  return agent_colors[sum % agent_colors.length]!
}

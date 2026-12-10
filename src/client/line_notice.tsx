// What the page says when the network it is on will not let it reach its computer
// (direct_road.ts): that it cannot, and what about the network is in the way, so the person
// knows to try another. It goes when the two meet.

import { useEffect, useState } from 'react'
import { blocked_words, why_words, type Why } from '../shared/direct_why'
import { icon_offline } from './icons'
import { Notice } from './notice'

function blocked_now(): Why | null {
  const { boardLine, boardLineWhy, boardRoad } = document.documentElement.dataset
  // At home the page has its computer by a nearer road: what its line says is no matter.
  const blocked = boardLine === 'blocked' && boardRoad !== 'home'
  const why = blocked && boardLineWhy !== undefined ? boardLineWhy : null
  return why !== null && why in why_words ? (why as Why) : null
}

// Why the page's line is blocked, or null while it is not.
export function use_line_blocked(): Why | null {
  const [why, why_set] = useState<Why | null>(blocked_now)

  useEffect(() => {
    const look = () => why_set(blocked_now())
    window.addEventListener('board-line', look)
    look()
    return () => window.removeEventListener('board-line', look)
  }, [])

  return why
}

export function LineNotice() {
  const why = use_line_blocked()
  return why === null ? null : <Notice floating icon={icon_offline} text={blocked_words(why)} />
}

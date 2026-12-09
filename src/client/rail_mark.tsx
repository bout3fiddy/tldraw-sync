// What the list of boards shows beside a board, and beside a project that is folded away: the
// answers not yet read on this device, counted on an evergreen stone as on Chat, and a plant that
// stands there, or grows round them, for as long as an agent is at work. The words for both are
// said by the row or the heading the mark sits in.

import { useEffect, useState } from 'react'
import { assert } from '../shared/assert'
import { plant_goes_ms, RailPlant, type Plant } from './rail_plant'

type MarkProps = { unread: number; working: boolean }

export function RailMark({ unread, working }: MarkProps) {
  assert(Number.isSafeInteger(unread) && unread >= 0, 'a mark counts answers')
  const plant = use_plant(working ? (unread > 0 ? 'wreath' : 'sprig') : null)

  if (unread === 0 && plant === null) return null

  return (
    <span className="rail__mark" aria-hidden="true">
      {plant && <RailPlant key={`${plant}${working}`} plant={plant} going={!working} />}
      {unread > 0 && (
        <span className="rail__unread" data-testid="rail-unread">
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </span>
  )
}

// The plant to show: the one that stands there now, and for a moment after the work is done the
// one that stood there, which is seen to go.
function use_plant(now: Plant | null): Plant | null {
  const [stood, stood_set] = useState(now)
  useEffect(() => {
    if (now !== null) return stood_set(now)

    const gone = window.setTimeout(() => stood_set(null), plant_goes_ms)
    return () => window.clearTimeout(gone)
  }, [now])
  return now ?? stood
}

// A board's row says too whether an agent is there, as its dot shows (`.rail__listening`).
export function mark_words({ unread, working, listening = false }: WordsProps): string {
  const answers = `, ${unread} new ${unread === 1 ? 'answer' : 'answers'}`
  const agent = working ? ', agent working' : listening ? ', agent listening' : ''
  return `${agent}${unread > 0 ? answers : ''}`
}

type WordsProps = MarkProps & { listening?: boolean }

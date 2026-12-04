// What the list of boards shows beside a board, and beside a project that is folded away: the
// answers not yet read on this device, counted on an evergreen stone as on Chat, and a ring that
// turns round them for as long as an agent is at work there. The words for both are said by the
// row or the heading the mark sits in.

import { assert } from '../shared/assert'
import { agent_tint } from './agent_color'

type MarkProps = { unread: number; working: boolean }

export function RailMark({ unread, working }: MarkProps) {
  assert(Number.isSafeInteger(unread) && unread >= 0, 'a mark counts answers')

  if (unread === 0 && !working) return null

  return (
    <span className="rail__mark" aria-hidden="true">
      {working && (
        <svg className="rail__ring" viewBox="0 0 26 26" style={agent_tint(undefined, [])}>
          <circle cx={13} cy={13} r={11.75} pathLength={100} />
        </svg>
      )}
      {unread > 0 && (
        <span className="rail__unread" data-testid="rail-unread">
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </span>
  )
}

export function mark_words({ unread, working }: MarkProps): string {
  const answers = `, ${unread} new ${unread === 1 ? 'answer' : 'answers'}`
  return `${working ? ', agent working' : ''}${unread > 0 ? answers : ''}`
}

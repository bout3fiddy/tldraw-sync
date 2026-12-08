// A page is one role, the pen or the stage, on one board at a time. The address names the board,
// so a page can be reloaded, bookmarked, or opened beside another on a different board, and the
// server never has to know which board anyone is looking at. Switching boards changes the
// address and mounts the new board afresh: nothing of one board's canvas carries to the next.

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  board_draw_path,
  board_label,
  board_page_parse,
  board_stage_path,
  type BoardSession,
} from '../shared/board_session'
import { boards_within, project_of } from '../shared/board_project'
import type { Role } from '../shared/constants'
import { use_sessions, type SessionsState } from './board_sessions'
import { DrawPage } from './draw_page'
import { Notice } from './notice'
import { use_stand } from './rail_stand'
import { SessionShell } from './session_rail'
import { StagePage } from './stage_page'

export function App({ role, initial }: { role: Role; initial: string | null }) {
  const [board, board_set] = useState(initial)
  const sessions = use_sessions()

  // Back and forward move between boards as they do between pages.
  useEffect(() => {
    const pop = () => {
      const parsed = board_page_parse(window.location.pathname)

      if (parsed !== null && parsed.role === role) board_set(parsed.id)
    }
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [role])

  const choose = useCallback(
    (id: string) => {
      if (id === board) return

      const pathname = role === 'draw' ? board_draw_path(id) : board_stage_path(id)
      window.history.pushState(null, '', pathname)
      board_set(id)
    },
    [board, role],
  )

  const { standing, stand_set, active } = use_place(role, board, sessions)
  const session = sessions.list?.find((candidate) => candidate.id === active) ?? null

  // A page which actually had this board open returns to its role's default address. A
  // stale bookmark still explains the missing board; it never silently opens another canvas.
  const last_known = useRef<string | null>(null)
  useEffect(() => {
    const previous = last_known.current
    last_known.current = session === null ? null : board

    if (session !== null || board === null || previous !== board) return

    if (board_page_parse(window.location.pathname)?.id !== board) return

    window.history.replaceState(null, '', role === 'draw' ? '/draw' : '/')
    board_set(null)
  }, [board, role, session])

  // The project a board is in is said with its name, wherever the name is said.
  const filed = session === null ? null : project_of(sessions.projects, session.id)
  const project = filed?.name ?? null
  const place = project === null ? '' : `${project} · `
  const title = session === null ? 'Board' : `${board_label(session)} · ${place}Board`
  useEffect(() => {
    window.document.title = title
  }, [title])

  return (
    <SessionShell
      role={role}
      sessions={sessions}
      active={active}
      title={session === null ? null : board_label(session)}
      project={project}
      stand={standing}
      onStand={stand_set}
      onChoose={choose}
    >
      {board_content(role, active, session, sessions.list === null, sessions.failed)}
    </SessionShell>
  )
}

// Where the list stands, and the board on screen. Where the list stood as the page opened picks
// the board at the role's own address; going up or into a project later moves the list, never
// the board on screen.
function use_place(role: Role, board: string | null, sessions: SessionsState) {
  const [stand, stand_set] = use_stand(role)
  const [opened_in] = useState(stand)
  const standing = sessions.projects.some((one) => one.id === stand) ? stand : null
  return { standing, stand_set, active: board_shown(board, sessions, opened_in) }
}

// The board the address names. At the role's own address, where the list stood as the page
// opened names it: the first board in that project, or the first board of all.
function board_shown(board: string | null, sessions: SessionsState, opened_in: string | null) {
  const listed = sessions.projects.some((one) => one.id === opened_in)
  const first = listed && opened_in !== null ? boards_within(sessions.projects, opened_in) : []
  return board ?? first[0] ?? sessions.list?.[0]?.id ?? null
}

function board_content(
  role: Role,
  board: string | null,
  session: BoardSession | null,
  listing: boolean,
  failed: boolean,
) {
  if (listing) {
    return <Notice text={failed ? 'The Mac is not answering.' : 'Finding the board…'} />
  }

  if (board === null) return null

  if (session === null) {
    return <Notice text="There is no such board. Open the list of boards to choose one." />
  }

  // Each board is mounted afresh: its sketch, canvas, chat and draft are its own.
  const title = board_label(session)

  if (role === 'draw') {
    return <DrawPage key={board} session={board} title={title} started_ms={session.created_at_ms} />
  }

  return (
    <StagePage
      key={`${board}:${session.created_at_ms}`}
      session={board}
      title={title}
      started_ms={session.created_at_ms}
    />
  )
}

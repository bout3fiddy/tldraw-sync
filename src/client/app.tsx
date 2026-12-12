// A page is one role, the pen or the stage, on one board at a time. The address names the board,
// so a page can be reloaded, bookmarked, or opened beside another on a different board, and the
// server never has to know which board anyone is looking at. Switching boards changes the
// address and mounts the new board afresh: nothing of one board's canvas carries to the next.

import { useCallback, useEffect, useRef, useState } from 'react'
import { LineNotice } from './line_notice'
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
import { feature_of_place } from '../shared/features'
import { use_features } from './features_data'
import { follow_board_chosen, follow_place_chosen, use_follow_sync } from './follow_bindings'
import { HomePage } from './home_page'
import { place_named, place_path, place_project, type Place, type Screen } from './home_place'
import { Notice } from './notice'
import { ProjectPage } from './project_page'
import { use_stand } from './rail_stand'
import { SessionShell } from './session_rail'
import { PacksPage } from './packs_page'
import { SettingsPage } from './settings_page'
import { StagePage } from './stage_page'
import { GuestBoardPage, GuestEndedPage, GuestKnockPage } from './guest_page'
import { use_multiplayer_me } from './multiplayer_data'

export function App({ role, initial }: { role: Role; initial: string | null }) {
  const flags = use_features()
  const guest_screen = use_guest_screen(flags)
  if (guest_screen !== null) return guest_screen
  return <OwnerApp role={role} initial={initial} />
}

function OwnerApp({ role, initial }: { role: Role; initial: string | null }) {
  const { board, board_set, place, choose, go, open, follow_board, follow_go } = use_address(
    role,
    initial,
  )
  const flags = use_features()
  const sessions = use_sessions()
  const board_ids = sessions.list?.map((one) => one.id) ?? []
  use_follow_sync(role, initial, flags?.follow === true, board_ids, follow_board, follow_go)
  const { standing, stand_set, active } = use_place(role, board, sessions)

  // The pen on no board is at Home, in its Settings or on a project's page. The stage is the
  // Mac's own screen, which always shows a board.
  const apart = role === 'draw' && board === null
  const shown = place_project(place)
  const screen: Screen = !apart ? 'board' : shown === null ? (place as Screen) : 'project'
  const opened = sessions.projects.find((one) => one.id === shown) ?? null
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

  const filed = session === null ? null : project_of(sessions.projects, session.id)
  use_app_title(screen, session, filed, opened)

  return (
    <SessionShell
      role={role}
      sessions={sessions}
      active={active}
      title={session === null ? null : board_label(session)}
      project={filed}
      stand={standing}
      onStand={stand_set}
      onChoose={choose}
      screen={screen}
      onScreen={go}
    >
      {screen === 'board' &&
        board_content(role, active, session, sessions.list === null, sessions.failed)}
      {screen === 'home' && <HomePage sessions={sessions} onChoose={choose} onGo={go} />}
      {screen === 'project' && (
        <ProjectPage
          project={opened}
          sessions={sessions}
          onChoose={choose}
          onHome={() => go('home')}
        />
      )}
      {screen === 'settings' && <SettingsPage onHome={() => go('home')} />}
      {screen === 'packs' && open && <PacksPage onHome={() => go('home')} />}
      <LineNotice />
    </SessionShell>
  )
}

// Whether the place may be shown. A place of a feature this computer has switched off is not
function use_app_title(
  screen: Screen,
  session: BoardSession | null,
  filed: { readonly name: string } | null,
  opened: { readonly name: string } | null,
): void {
  const project = filed?.name ?? null
  const within = project === null ? '' : `${project} · `
  const named = session === null ? 'Board' : `${board_label(session)} · ${within}Board`
  const project_title = opened?.name ?? 'Project'
  const titles = { home: 'Home', settings: 'Settings', packs: 'Packs', project: project_title }
  const title = screen === 'board' ? named : `${titles[screen]} · Board`
  useEffect(() => {
    window.document.title = title
  }, [title])
}

// Whether the place may be shown. A place of a feature this computer has switched off is not
// there, and its address becomes Home's; until the computer has said, the place waits, empty.
function use_place_open(place: Place, leave: () => void): boolean {
  const flags = use_features()
  const flagged = feature_of_place(place)
  const closed = flagged !== null && flags?.[flagged] === false
  useEffect(() => {
    if (closed) leave()
  }, [closed, leave])
  return flagged === null || flags?.[flagged] === true
}

// Where the page is: on a board, or on none, at Home, in Settings or on a project's page. The
// address says it, and back and forward move between them as they do between pages.
function use_address(role: Role, initial: string | null) {
  const [board, board_set] = useState(initial)
  const [place, place_set] = useState(() => place_named(window.location.search))

  // Back and forward move between boards and places as they do between pages.
  useEffect(() => {
    const pop = () => {
      const parsed = board_page_parse(window.location.pathname)

      if (parsed === null || parsed.role !== role) return

      board_set(parsed.id)
      place_set(place_named(window.location.search))
    }
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [role])

  const follow_board = useCallback(
    (id: string) => {
      if (id === board) return

      const pathname = role === 'draw' ? board_draw_path(id) : board_stage_path(id)
      window.history.replaceState(null, '', pathname)
      board_set(id)
    },
    [board, role],
  )

  const choose = useCallback(
    (id: string) => {
      if (id === board) return

      const pathname = role === 'draw' ? board_draw_path(id) : board_stage_path(id)
      window.history.pushState(null, '', pathname)
      board_set(id)
      follow_board_chosen(role, id)
    },
    [board, role],
  )

  const follow_go = useCallback((to: Place) => {
    window.history.replaceState(null, '', place_path(to, window.location.search))
    board_set(null)
    place_set(to)
  }, [])

  const go = useCallback((to: Place) => {
    window.history.pushState(null, '', place_path(to, window.location.search))
    board_set(null)
    place_set(to)
    follow_place_chosen(to)
  }, [])

  // Home, in place of an address that names nowhere: back does not return to it.
  const leave = useCallback(() => {
    window.history.replaceState(null, '', place_path('home', window.location.search))
    place_set('home')
  }, [])

  const open = use_place_open(role === 'draw' && board === null ? place : 'home', leave)
  return { board, board_set, place, choose, go, open, follow_board, follow_go }
}

function guest_code_from_url(): string | null {
  const code = new URLSearchParams(window.location.search).get('guest')
  return code !== null && /^[0-9a-f]{32}$/.test(code) ? code : null
}

function guest_mode_hint(): boolean {
  try {
    return window.sessionStorage.getItem('tldraw-sync.guest-mode') === '1'
  } catch {
    return false
  }
}

function use_guest_screen(flags: ReturnType<typeof use_features>) {
  const raw_code = guest_code_from_url()
  const hinted = raw_code !== null || guest_mode_hint()
  const mp_on = flags?.multiplayer === true
  const me = use_multiplayer_me(mp_on && raw_code === null)

  if (flags === null && hinted) return <Notice text="Opening the shared board" />
  if (!mp_on) return null
  if (raw_code !== null) return <GuestKnockPage code={raw_code} />
  if (me.kind === 'loading' && hinted) return <Notice text="Opening the shared board" />
  if (me.kind === 'revoked') return <GuestEndedPage />
  if (me.kind === 'guest') {
    return (
      <GuestBoardPage
        guest={me.guest}
        board_name={me.board_name}
        owner_name={me.owner_name}
      />
    )
  }
  return null
}

// Where the list stands, and the board on screen. Where the list stood as the page opened picks
// the board at the role's own address; going up or into a project later moves the list, never
// the board on screen.
function use_place(role: Role, board: string | null, sessions: SessionsState) {
  const [stand, stand_set] = use_stand(role)
  const [opened_in] = useState(stand)
  const standing = sessions.projects.some((one) => one.id === stand) ? stand : null
  return { standing, stand_set, active: board_shown(role, board, sessions, opened_in) }
}

// The board the address names. At the stage's own address, where the list stood as the page
// opened names it: the first board in that project, or the first board of all. The pen's own
// address names no board: it is Home.
function board_shown(
  role: Role,
  board: string | null,
  sessions: SessionsState,
  opened_in: string | null,
) {
  if (role === 'draw') return board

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
    return <Notice text={failed ? 'The computer is not answering.' : 'Finding the board…'} />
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

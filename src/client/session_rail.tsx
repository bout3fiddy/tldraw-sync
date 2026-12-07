// The list of boards, down the left edge, like the conversations of a chat app: a new board at
// the top, then every board, the one on screen marked. It stays out of the way of the canvas.
// Closed, it is one small button in the corner; open, it lies over the board until a board is
// chosen, the canvas is touched or it is pulled away to the left, and it slides away as it
// came. On a wide screen it can be pinned open beside the board.
//
// Every board is a real link, so a board opens in a tab or window of its own with the usual
// modifier click, and two boards can be watched side by side.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { assert } from '../shared/assert'
import {
  board_default_id,
  board_draw_path,
  board_label,
  board_name_clean,
  board_stage_path,
  type BoardSession,
} from '../shared/board_session'
import {
  boards_loose,
  boards_within,
  project_boards,
  projects_in,
  type BoardProject,
} from '../shared/board_project'
import { board_name_length_max, type Role } from '../shared/constants'
import {
  project_create,
  projects_refiled,
  projects_with,
  session_create,
  session_order,
  session_rename,
  type SessionsState,
} from './board_sessions'
import { news_unread } from './chat_lanes'
import { read_key, reads_stored } from './chat_state'
import {
  icon_boards,
  icon_close,
  icon_pin,
  icon_plus,
  icon_project_new,
  icon_step_back,
} from './icons'
import { filing_items, NameField, ProjectSection } from './rail_projects'
import { mark_words, RailMark } from './rail_mark'
import { BoardList } from './rail_reorder'
import { BoardActions } from './board_actions'
import { BoardMenuContext, type BoardMenuItem } from './board_menu'
import { TitleSlotContext } from './title_slot'
import { use_presence } from './motion'
import { pull_listen } from './pull'

type ShellProps = {
  role: Role
  sessions: SessionsState
  active: string | null

  // The name of the board on screen, shown beside the button for the list, after the name of
  // its project when it is in one.
  title: string | null
  project: string | null

  // The project the list stands in, or null at the top. See `use_stand`.
  stand: string | null
  onStand: (id: string | null) => void
  onChoose: (id: string) => void
  children: ReactNode
}

const rail_id = 'board-rail'
const wide_query = '(min-width: 1200px)'

export function SessionShell(props: ShellProps) {
  const { role, sessions, active, title, project, stand, onStand, onChoose, children } = props
  const wide = use_media(wide_query)
  const [pinned, pinned_set] = use_stored_flag(`tldraw-sync.rail.${role}`)
  const [open, open_set] = useState(false)
  const [menu, menu_set] = useState<readonly BoardMenuItem[]>([])
  const [slot, slot_set] = useState<HTMLElement | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const docked = wide && pinned
  const empty = sessions.list?.length === 0
  const shown = empty || docked || open

  const close = useCallback(() => {
    open_set(false)
    pinned_set(false)
    window.requestAnimationFrame(() => toggle.current?.focus())
  }, [pinned_set])

  // In the drawer, choosing a board hands the screen straight back to the pen.
  const choose = useCallback(
    (id: string) => {
      onChoose(id)

      if (!docked) open_set(false)
    },
    [docked, onChoose],
  )

  const mode = docked ? 'docked' : open ? 'open' : 'closed'
  const presence = use_presence<HTMLElement>(shown)
  const lies_over = !empty && !docked
  return (
    <div className="shell" data-rail={mode}>
      <BoardMenuContext.Provider value={menu_set}>
        <TitleSlotContext.Provider value={slot}>
          <div className="shell__board">{children}</div>
        </TitleSlotContext.Provider>
      </BoardMenuContext.Provider>
      <div className="headline">
        {!shown && (
          <Headline toggle={toggle} title={title} project={project} onOpen={() => open_set(true)} />
        )}
        <div className="headline__slot" ref={slot_set} />
      </div>
      {presence.mounted && lies_over && (
        <div className="rail-scrim" onPointerDown={close} {...presence.props} />
      )}
      {presence.mounted && (
        <Rail
          node={presence.ref}
          leaving={presence.props}
          role={role}
          sessions={sessions}
          active={active}
          stand={stand}
          onStand={onStand}
          docked={docked}
          wide={wide}
          menu={menu}
          onMenu={() => {
            if (!docked) open_set(false)
          }}
          onChoose={choose}
          onPin={() => pinned_set(!pinned)}
          onClose={close}
        />
      )}
    </div>
  )
}

type HeadlineProps = {
  toggle: RefObject<HTMLButtonElement>
  title: string | null
  project: string | null
  onOpen: () => void
}

// The button for the list, and the name of the board on screen.
function Headline({ toggle, title, project, onOpen }: HeadlineProps) {
  return (
    <div className="title">
      <button
        ref={toggle}
        type="button"
        className="rail-toggle"
        aria-expanded={false}
        aria-controls={rail_id}
        aria-label="Boards"
        title="Boards"
        onClick={onOpen}
      >
        {icon_boards}
      </button>
      {title !== null && <Title name={title} project={project} />}
    </div>
  )
}

// The board's name, after the name of its project when it is in one.
function Title({ name, project }: { name: string; project: string | null }) {
  return (
    <h1 className="title__name">
      {project !== null && <span className="title__project">{project}</span>}
      {name}
    </h1>
  )
}

type RailProps = {
  // The list itself, and what it carries while it leaves.
  node: RefObject<HTMLElement>
  leaving: object
  role: Role
  sessions: SessionsState
  active: string | null
  stand: string | null
  onStand: (id: string | null) => void
  docked: boolean
  wide: boolean
  menu: readonly BoardMenuItem[]
  onMenu: () => void
  onChoose: (id: string) => void
  onPin: () => void
  onClose: () => void
}

function Rail(props: RailProps) {
  const { role, sessions, active, stand, onStand, docked, wide, menu, onMenu, onChoose } = props
  const rail = props.node
  const making = use_making(sessions, stand, onChoose)
  const { creating, naming, naming_set, problem, problem_set, create, name_project } = making
  const empty = sessions.list?.length === 0 && sessions.projects.length === 0
  use_rail_focus(rail, docked, empty)
  const away = use_rail_away(rail, !docked && !empty, props.onClose)

  return (
    <aside
      id={rail_id}
      ref={rail}
      className="rail"
      aria-label="Boards"
      {...props.leaving}
      {...away}
    >
      {empty ? (
        <header className="rail__header"><h2 className="rail__title">Boards</h2></header>
      ) : (
        <RailHeader
          docked={docked}
          wide={wide}
          projects={sessions.projects}
          stand={stand}
          onStand={onStand}
          onProject={() => naming_set(true)}
          onPin={props.onPin}
          onClose={props.onClose}
        />
      )}
      <button
        type="button"
        className="rail__new"
        disabled={creating}
        onClick={() => void create(stand)}
      >
        {icon_plus}
        <span>New board</span>
      </button>
      {naming && (
        <NameField
          initial=""
          label="Project name"
          placeholder="Name this project"
          onDone={(name) => void name_project(name)}
        />
      )}
      {problem !== null && (
        <p className="rail__problem" role="status">
          {problem}
        </p>
      )}
      <RailList
        role={role}
        sessions={sessions}
        active={active}
        stand={stand}
        menu={menu}
        creating={creating}
        onStand={onStand}
        onMenu={onMenu}
        onChoose={onChoose}
        onCreate={(project) => void create(project)}
        onProblem={problem_set}
      />
    </aside>
  )
}

// Opened as a drawer, the list takes the focus, on the board shown, and Escape gives it back.
// Lying over the board, the list is put away by Escape, or pulled away to the left with a
// finger, unless the finger has lifted a board to move it. What the list itself carries for it.
function use_rail_away(rail: RefObject<HTMLElement>, over: boolean, close: () => void) {
  const closing = useRef(close)
  closing.current = close
  useEffect(() => {
    const element = rail.current

    if (!over || element === null) return

    const held = () => element.querySelector('[data-held]') !== null
    return pull_listen(element, -1, () => closing.current(), held)
  }, [rail, over])
  return {
    'data-pulls': over,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape' && over) close()
    },
  }
}

function use_rail_focus(rail: RefObject<HTMLElement>, docked: boolean, empty: boolean) {
  useEffect(() => {
    if (docked && !empty) return

    const element = rail.current
    const target =
      element?.querySelector<HTMLElement>('[aria-current="page"]') ??
      element?.querySelector<HTMLElement>('.rail__new')
    target?.focus()
  }, [rail, docked, empty])
}

// Making a board, in a project or in none, and making a project where the list stands: what is
// in hand, and what went wrong with the last one.
function use_making(
  sessions: SessionsState,
  stand: string | null,
  onChoose: (id: string) => void,
) {
  const [creating, creating_set] = useState(false)
  const [naming, naming_set] = useState(false)
  const [problem, problem_set] = useState<string | null>(null)

  const create = async (project: string | null = null) => {
    if (creating) return

    creating_set(true)
    problem_set(null)
    const outcome = await session_create(project)
    creating_set(false)

    if (outcome.kind === 'full') return problem_set('There are as many boards as there can be.')

    if (outcome.kind === 'failed') return problem_set('The Mac did not answer. Try again.')

    const id = outcome.session.id
    sessions.merge(outcome.session, true)

    if (project !== null) sessions.file((all) => projects_refiled(all, id, project))

    onChoose(id)
  }

  const name_project = async (name: string | null) => {
    naming_set(false)

    if (name === null) return

    const made = await project_create(name, stand)
    problem_set(made === null ? 'Project not made. Check the list and try again.' : null)

    if (made !== null) sessions.file((all) => projects_with(all, made))
  }

  return { creating, naming, naming_set, problem, problem_set, create, name_project }
}

type HeaderProps = {
  docked: boolean
  wide: boolean

  // The projects, and the one the list stands in.
  projects: readonly BoardProject[]
  stand: string | null
  onStand: (id: string | null) => void
  onProject: () => void
  onPin: () => void
  onClose: () => void
}

// Pinning is offered only where there is room to keep the list beside the board. Standing in
// a project, the list is named for it, and the arrow before the name goes up one level.
function RailHeader(props: HeaderProps) {
  const { docked, wide, projects, stand, onStand, onProject, onPin, onClose } = props
  const stood = projects.find((one) => one.id === stand) ?? null
  const up = projects.find((one) => one.id === stood?.parent)?.name ?? null
  return (
    <header className="rail__header" data-stood={stood !== null}>
      {stood !== null && (
        <button
          type="button"
          className="rail__icon rail__up"
          aria-label={`Up to ${up ?? 'all boards'}`}
          title={`Up to ${up ?? 'all boards'}`}
          onClick={() => onStand(stood.parent ?? null)}
        >
          {icon_step_back}
        </button>
      )}
      <h2 className="rail__title" title={stood?.name}>
        {stood?.name ?? 'Boards'}
      </h2>
      <button
        type="button"
        className="rail__icon"
        aria-label="New project"
        title="New project"
        onClick={onProject}
      >
        {icon_project_new}
      </button>
      {wide && (
        <button
          type="button"
          className="rail__icon"
          aria-pressed={docked}
          aria-label="Keep the list open"
          title="Keep the list open"
          onClick={onPin}
        >
          {icon_pin}
        </button>
      )}
      <button
        type="button"
        className="rail__icon"
        aria-label="Close the list of boards"
        title="Close"
        onClick={onClose}
      >
        {icon_close}
      </button>
    </header>
  )
}

type ListProps = {
  role: Role
  sessions: SessionsState
  active: string | null
  stand: string | null
  menu: readonly BoardMenuItem[]
  creating: boolean
  onStand: (id: string | null) => void
  onMenu: () => void
  onChoose: (id: string) => void
  onCreate: (project: string) => void
  onProblem: (text: string | null) => void
}

// Each project under its heading, with the projects inside it under theirs, then the boards in
// none. Standing in a project, the list is only what is in it: its projects, then its boards.
function RailList(props: ListProps) {
  const { sessions, active, stand } = props

  // A heading the person folded or unfolded stays as they left it for this visit. Otherwise
  // the project holding the board on screen is open, and so is one with nothing in it yet, and
  // standing in a project, so are the projects directly in it: they are what the person went to.
  const [folds, folds_set] = useState<Readonly<Record<string, boolean>>>({})
  const unread = use_unread(sessions, active)
  const { list, projects } = sessions

  if (list === null || (list.length === 0 && projects.length === 0)) {
    return <RailStatus sessions={sessions} />
  }

  const stood = projects.find((project) => project.id === stand) ?? null
  const loose = stood === null ? boards_loose(projects, list, sessions.arranged) : []
  const own = stood === null ? loose : project_boards(stood, list)
  const headed = stood === null && projects.length > 0
  const { row, order } = rail_rows(props, unread)
  const section = (project: BoardProject): ReactNode => {
    const within = boards_within(projects, project.id)
    const inner = projects_in(projects, project.id)
    const empty = within.length === 0 && inner.length === 0
    const shown = empty || (stand !== null && project.parent === stand)
    const open = folds[project.id] ?? (shown || (active !== null && within.includes(active)))
    return (
      <ProjectSection
        key={project.id}
        role={props.role}
        project={project}
        open={open}
        count={within.length}
        empty={empty}
        unread={within.reduce((sum, id) => sum + unread(id), 0)}
        working={within.some((id) => sessions.working.includes(id))}
        sessions={sessions}
        creating={props.creating}
        onToggle={() => folds_set({ ...folds, [project.id]: !open })}
        onStand={() => props.onStand(project.id)}
        onCreate={() => props.onCreate(project.id)}
        onProblem={props.onProblem}
      >
        {inner.map(section)}
        <BoardList
          boards={project_boards(project, list)}
          onOrder={(boards) => void order(project.id, boards)}
          row={row}
        />
      </ProjectSection>
    )
  }

  return (
    <nav className="rail__nav" aria-label={stood === null ? 'All boards' : `In ${stood.name}`}>
      {projects_in(projects, stood?.id ?? null).map(section)}
      {headed && loose.length > 0 && <h3 className="rail__loose">In no project</h3>}
      <BoardList
        boards={own}
        headed={headed}
        onOrder={(boards) => void order(stood?.id ?? null, boards)}
        row={row}
      />
    </nav>
  )
}

// What the list says while it has no boards to show: loading, not answered, or none yet.
function RailStatus({ sessions }: { sessions: SessionsState }) {
  if (sessions.list !== null) return <p className="rail__problem">No boards yet.</p>

  const text = sessions.failed ? 'The Mac is not answering.' : 'Loading the boards'
  return (
    <p className="rail__problem" role="status">
      {text}
    </p>
  )
}

// How many answers wait unread on a board, as this device knows it. The board on screen has
// its own count on Chat, kept as answers arrive, and none here. What another tab reads is read.
function use_unread(sessions: SessionsState, active: string | null): (id: string) => number {
  const [, read_set] = useState(0)
  useEffect(() => {
    const heard = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(read_key(''))) read_set((count) => count + 1)
    }
    window.addEventListener('storage', heard)
    return () => window.removeEventListener('storage', heard)
  }, [])
  return (id) => {
    const news = sessions.news[id]
    return id === active || news === undefined ? 0 : news_unread(news, reads_stored(id))
  }
}

// One board's row, and what rearranging a list of them does.
function rail_rows(props: ListProps, unread: (id: string) => number) {
  const { role, sessions, active, menu, onMenu, onChoose, onProblem } = props

  // The page shows the new order at once; the next list from the board has the last word.
  const order = async (project: string | null, boards: string[]) => {
    sessions.arrange(project, boards)
    const kept = await session_order(project, boards)
    onProblem(kept ? null : 'Order not kept. Check the list and try again.')
  }

  const row = (session: BoardSession) => (
    <RailItem
      key={session.id}
      role={role}
      session={session}
      active={session.id === active}
      unread={unread(session.id)}
      working={sessions.working.includes(session.id)}
      menu={[
        ...filing_items(session, sessions, onProblem),
        ...(session.id === active ? menu : none),
      ]}
      onMenu={onMenu}
      onChoose={onChoose}
      onRenamed={sessions.merge}
      onRemoved={sessions.remove}
    />
  )
  return { row, order }
}

type ItemProps = {
  role: Role
  session: BoardSession
  active: boolean
  unread: number
  working: boolean
  menu: readonly BoardMenuItem[]
  onMenu: () => void
  onChoose: (id: string) => void
  onRenamed: (session: BoardSession) => void
  onRemoved: (id: string) => void
}

const none: readonly BoardMenuItem[] = []

function RailItem(props: ItemProps) {
  const { role, session, active, unread, working, menu } = props
  const { onMenu, onChoose, onRenamed, onRemoved } = props
  const row = useRef<HTMLLIElement>(null)
  const [editing, editing_set] = useState(false)
  const [problem, problem_set] = useState<string | null>(null)
  const label = board_label(session)
  const href = role === 'draw' ? board_draw_path(session.id) : board_stage_path(session.id)

  if (editing) {
    return (
      <li className="rail__item">
        <RenameField
          session={session}
          onDone={(renamed) => {
            editing_set(false)
            problem_set(renamed === 'failed' ? 'Not renamed: the Mac did not answer.' : null)

            if (renamed !== null && renamed !== 'failed') onRenamed(renamed)

            window.requestAnimationFrame(() => {
              if (document.activeElement === document.body) row.current?.querySelector('a')?.focus()
            })
          }}
        />
      </li>
    )
  }

  return (
    <li ref={row} className="rail__item" data-active={active} data-board={session.id}>
      <a
        className="rail__link"
        href={href}
        draggable={false}
        aria-current={active ? 'page' : undefined}
        onClick={(event) => {

          // A plain click switches here; a modifier click opens the board in its own tab.
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

          if (event.altKey) return

          event.preventDefault()
          onChoose(session.id)
        }}
      >
        <span className={session.name === null ? 'rail__name rail__name--untitled' : 'rail__name'}>
          {label}
        </span>
        {session.name === null && session.id !== board_default_id && (
          <span className="rail__meta">{created_text(session.created_at_ms)}</span>
        )}
        {problem !== null && (
          <span className="rail__meta rail__meta--problem" role="status">{problem}</span>
        )}
        <span className="visually-hidden">{mark_words({ unread, working })}</span>
      </a>
      <RailMark unread={unread} working={working} />
      <BoardActions
        session={session}
        extra={menu}
        onExtra={onMenu}
        onRename={() => editing_set(true)}
        onRemove={onRemoved}
        onError={() => problem_set('Deletion not confirmed. Check the list and try again.')}
      />
    </li>
  )
}

type Renamed = BoardSession | 'failed' | null

// Enter or leaving the field saves; Escape, or a name left empty or unchanged, keeps the old.
function RenameField({ session, onDone }: { session: BoardSession; onDone: (r: Renamed) => void }) {
  const [draft, draft_set] = useState(session.name ?? '')
  const done = useRef(false)

  const finish = async (save: boolean) => {
    if (done.current) return

    done.current = true
    const name = save ? board_name_clean(draft, board_name_length_max) : null

    if (name === null || name === session.name) return onDone(null)

    const outcome = await session_rename(session.id, name)
    assert(outcome.kind === 'failed' || outcome.session.id === session.id, 'renamed in place')
    onDone(outcome.kind === 'renamed' ? outcome.session : 'failed')
  }

  return (
    <form
      className="rail__rename-form"
      onSubmit={(event) => {
        event.preventDefault()
        void finish(true)
      }}
    >
      <input
        className="rail__input"
        aria-label="Board name"
        value={draft}
        maxLength={board_name_length_max}
        autoFocus
        enterKeyHint="done"
        placeholder="Name this board"
        onChange={(event) => draft_set(event.target.value)}
        onBlur={() => void finish(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return

          event.stopPropagation()
          void finish(false)
        }}
      />
    </form>
  )
}

// When an unnamed board was made, which is what tells unnamed boards apart.
function created_text(created_at_ms: number): string {
  const created = new Date(created_at_ms)
  const today = new Date().toDateString() === created.toDateString()
  const time = created.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

  if (today) return `Today, ${time}`

  return `${created.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`
}

function use_media(query: string): boolean {
  const [matches, matches_set] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const change = () => matches_set(media.matches)
    media.addEventListener('change', change)
    change()
    return () => media.removeEventListener('change', change)
  }, [query])
  return matches
}

// A choice this device remembers, like the view.
function use_stored_flag(key: string): [boolean, (value: boolean) => void] {
  const [value, value_set] = useState(() => {
    try {
      return window.localStorage.getItem(key) === 'true'
    } catch {
      return false
    }
  })
  const store = useCallback(
    (next: boolean) => {
      value_set(next)

      try {
        window.localStorage.setItem(key, String(next))
      } catch {
        // Private browsing may refuse storage; the choice still holds for this visit.
      }
    },
    [key],
  )
  return [value, store]
}

// The list of boards as a page sees it. A page asks for the list on a fixed interval, one request
// at a time, so a name set on another device, or by an agent's first cleanup, shows up without
// a reload. Creating and renaming answer with the board as it now is, which is merged into the
// list at once; a list requested before that merge is dropped rather than allowed to undo it.

import { useCallback, useEffect, useRef, useState } from 'react'
import { page_write } from './page_generation'
import { assert } from '../shared/assert'
import { news_valid, type BoardNews } from '../shared/board_news'
import {
  arranged_consistent,
  project_id_pattern,
  projects_consistent,
  type BoardProject,
  type Filing,
} from '../shared/board_project'
import { board_id_pattern, type BoardSession } from '../shared/board_session'
import {
  board_projects_count_max,
  board_sessions_count_max,
  board_sessions_poll_interval_ms,
  path_sessions,
  path_sessions_rename,
  path_sessions_delete,
  path_sessions_move,
  path_projects,
  path_projects_rename,
  path_projects_delete,
  path_projects_move,
} from '../shared/constants'

export type SessionsState = {

  // Null until the first list arrives.
  readonly list: readonly BoardSession[] | null

  // The projects the boards are filed in, from the same answer as the list.
  readonly projects: readonly BoardProject[]

  // The boards in no project, in the order a person gave them. See `boards_loose`.
  readonly arranged: readonly string[]

  // Each board's latest answers, for the mark on a board that holds something unread.
  readonly news: Readonly<Record<string, BoardNews>>

  // The boards where an agent is at work now.
  readonly working: readonly string[]

  // The boards where an agent is there now, at work or waiting for words.
  readonly listening: readonly string[]

  // The board did not answer the last request for the list.
  readonly failed: boolean
  merge(session: BoardSession, created?: boolean): void
  remove(id: string): void

  // Applies a change the board has confirmed to the projects, ahead of the next list.
  file(change: (projects: readonly BoardProject[]) => readonly BoardProject[]): void

  // Files everything as `filing` has it, ahead of the next list: one board or project put in
  // another place by hand. Its boards in no project are in the order the page lists them.
  place(filing: Filing): void
}

type Listed = {
  sessions: readonly BoardSession[]
  projects: readonly BoardProject[]
  arranged: readonly string[]
  news: Readonly<Record<string, BoardNews>>
  working: readonly string[]
  listening: readonly string[]
}

export type CreateOutcome =
  { kind: 'created'; session: BoardSession } | { kind: 'full' } | { kind: 'failed' }

export type RenameOutcome = { kind: 'renamed'; session: BoardSession } | { kind: 'failed' }

type Marks = Pick<Listed, 'news' | 'working' | 'listening'>

const marks_of = ({ news, working, listening }: Listed): Marks => ({ news, working, listening })

const request_timeout_ms = 5000

export function use_sessions(): SessionsState {
  const [list, list_set] = useState<readonly BoardSession[] | null>(null)
  const [projects, projects_set] = useState<readonly BoardProject[]>([])
  const [arranged, arranged_set] = useState<readonly string[]>([])
  const [marks, marks_set] = useState<Marks>({ news: {}, working: [], listening: [] })
  const [failed, failed_set] = useState(false)
  // Counts merges, so a list requested before a merge is known to be older than it.
  const merges = useRef(0)
  useEffect(() => {
    let stopped = false
    let timer = 0
    let text_shown = ''
    let shown_generation = -1

    // One poll. A hidden page asks only for its first list, and catches up once shown.
    const poll = async (): Promise<void> => {
      const merges_before = merges.current
      const skipped = window.document.hidden && text_shown !== ''
      const text = skipped ? text_shown : await list_get()

      if (!stopped && !skipped) {
        const sessions = text === null ? null : sessions_parse(text)
        failed_set(sessions === null)

        const changed = text !== text_shown || shown_generation !== merges_before

        if (sessions !== null && changed && merges.current === merges_before) {
          shown_generation = merges_before
          text_shown = text as string
          list_set(sessions.sessions)
          projects_set(sessions.projects)
          arranged_set(sessions.arranged)
          marks_set(marks_of(sessions))
        }
      }

      if (!stopped) timer = window.setTimeout(() => void poll(), board_sessions_poll_interval_ms)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [])

  const merge = useCallback((session: BoardSession, created = false) => {
    assert(board_id_pattern.test(session.id), 'a merged board has a valid id')
    merges.current += 1
    list_set((previous) => list_merged(previous, session, created))
  }, [])

  const remove = useCallback((id: string) => {
    merges.current += 1
    list_set((previous) => previous?.filter((session) => session.id !== id) ?? null)
    projects_set((previous) => projects_without(previous, id))
  }, [])

  const file = useCallback<SessionsState['file']>((change) => {
    merges.current += 1
    projects_set(change)
  }, [])

  const place = useCallback<SessionsState['place']>((filing) => {
    merges.current += 1
    projects_set(filing.projects)
    arranged_set(filing.loose)
  }, [])

  return { list, projects, arranged, ...marks, failed, merge, remove, file, place }
}

// The list with `session` as the board now has it: in its place, or last when just made.
function list_merged(
  previous: readonly BoardSession[] | null,
  session: BoardSession,
  created: boolean,
): readonly BoardSession[] | null {
  const others = (previous ?? []).filter((candidate) => candidate.id !== session.id)
  const index = (previous ?? []).findIndex((candidate) => candidate.id === session.id)

  if (index < 0) return created ? [...others, session] : previous

  return [...others.slice(0, index), session, ...others.slice(index)]
}

async function list_get(): Promise<string | null> {
  try {
    const response = await fetch(path_sessions, {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(request_timeout_ms),
    })
    return response.ok ? await response.text() : null
  } catch {
    return null
  }
}

// Only what a page needs, checked: a list from the board is still read as untrusted.
function sessions_parse(text: string): Listed | null {
  let json: unknown

  try {
    json = JSON.parse(text)
  } catch {
    return null
  }

  const sessions = (json as { sessions?: unknown } | null)?.sessions

  if (!Array.isArray(sessions) || sessions.length > board_sessions_count_max) return null

  if (!sessions.every(session_valid)) return null

  const ids = new Set(sessions.map((session) => session.id))

  if (ids.size !== sessions.length) return null

  // A board from before projects sends none.
  const projects = (json as { projects?: unknown }).projects ?? []

  if (!Array.isArray(projects) || projects.length > board_projects_count_max) return null

  if (!projects.every(project_valid) || !projects_consistent(projects, ids)) return null

  // The boards in no project, as a person arranged them. A board from before that sends none.
  const arranged = (json as { arranged?: unknown }).arranged ?? []
  const named =
    Array.isArray(arranged) && arranged.every((id): id is string => typeof id === 'string')

  if (!named || !arranged_consistent(arranged, projects, ids)) return null

  // A board from before the marks sends no news, and news that cannot be read marks nothing.
  // One from before the dots says nowhere an agent is there.
  const { news, working, listening } = json as Record<string, unknown>
  return {
    sessions,
    projects,
    arranged,
    news: news_valid(news) ? news : {},
    working: Array.isArray(working) ? working.filter((id) => ids.has(id)) : [],
    listening: Array.isArray(listening) ? listening.filter((id) => ids.has(id)) : [],
  }
}

function project_valid(value: unknown): value is BoardProject {
  if (value === null || typeof value !== 'object') return false

  const project = value as Record<string, unknown>
  return (
    typeof project.id === 'string' &&
    project_id_pattern.test(project.id) &&
    typeof project.name === 'string' &&
    typeof project.created_at_ms === 'number' &&
    Array.isArray(project.boards) &&
    project.boards.every((board) => typeof board === 'string' && board_id_pattern.test(board)) &&
    (project.parent === undefined ||
      (typeof project.parent === 'string' && project_id_pattern.test(project.parent)))
  )
}

// The projects with `session` filed at the top of `to`, or in none.
export function projects_refiled(
  projects: readonly BoardProject[],
  session: string,
  to: string | null,
): readonly BoardProject[] {
  assert(board_id_pattern.test(session), 'a filed board has a valid id')
  return projects_without(projects, session).map((project) =>
    project.id === to ? { ...project, boards: [session, ...project.boards] } : project,
  )
}

// The projects with `project` as the board now has it: in its place, or, new, at the top, as
// the board puts it.
export function projects_with(
  projects: readonly BoardProject[],
  project: BoardProject,
): readonly BoardProject[] {
  if (!projects.some((other) => other.id === project.id)) return [project, ...projects]

  return projects.map((other) => (other.id === project.id ? project : other))
}

function projects_without(projects: readonly BoardProject[], session: string) {
  return projects.map((project) => ({
    ...project,
    boards: project.boards.filter((board) => board !== session),
  }))
}

function session_valid(value: unknown): value is BoardSession {
  if (value === null || typeof value !== 'object') return false

  const session = value as Record<string, unknown>
  return (
    typeof session.id === 'string' &&
    board_id_pattern.test(session.id) &&
    (session.name === null || typeof session.name === 'string') &&
    typeof session.created_at_ms === 'number'
  )
}

export async function session_create(project: string | null = null): Promise<CreateOutcome> {
  const response = await post(path_sessions, project === null ? {} : { project })

  if (response === null) return { kind: 'failed' }

  if (response.status === 409) return { kind: 'full' }

  const session = (response.body as { session?: unknown }).session

  if (!response.ok || !session_valid(session)) return { kind: 'failed' }

  return { kind: 'created', session }
}

export async function session_rename(id: string, name: string): Promise<RenameOutcome> {
  assert(board_id_pattern.test(id), 'a renamed board has a valid id')
  const response = await post(path_sessions_rename, { session: id, name })

  if (response === null) return { kind: 'failed' }

  const session = (response.body as { session?: unknown }).session

  if (!response.ok || !session_valid(session)) return { kind: 'failed' }

  return { kind: 'renamed', session }
}

export async function session_delete(session: BoardSession): Promise<boolean> {
  const response = await post(path_sessions_delete, { session: session.id, name: session.name })
  return response?.ok === true && (response.body as { deleted?: unknown }).deleted === session.id
}

// A project as the board now has it, or null when the change was not confirmed. A project is
// made at the top, or in `parent`.
export async function project_create(
  name: string,
  parent: string | null = null,
): Promise<BoardProject | null> {
  return project_answer(await post(path_projects, parent === null ? { name } : { name, parent }))
}

// Files the project in `to`, or at the top, given that it is in `from`, at place `index` among
// the projects there.
export async function project_move(
  project: string,
  to: string | null,
  from: string | null,
  index: number,
): Promise<BoardProject | null> {
  assert(Number.isInteger(index) && index >= 0, 'a place is counted from the top')
  return project_answer(await post(path_projects_move, { project, to, from, index }))
}

export async function project_rename(id: string, name: string): Promise<BoardProject | null> {
  return project_answer(await post(path_projects_rename, { project: id, name }))
}

export async function project_delete(project: BoardProject): Promise<boolean> {
  const response = await post(path_projects_delete, { project: project.id, name: project.name })
  return response?.ok === true && (response.body as { deleted?: unknown }).deleted === project.id
}

// Files `session` in `to`, given that it is in `from`, at place `index` among the boards
// there; null is no project.
export async function session_move(
  session: string,
  to: string | null,
  from: string | null,
  index: number,
) {
  assert(board_id_pattern.test(session), 'a moved board has a valid id')
  assert(Number.isInteger(index) && index >= 0, 'a place is counted from the top')
  const response = await post(path_sessions_move, { session, project: to, from, index })
  return response?.ok === true && (response.body as { session?: unknown }).session === session
}

function project_answer(response: Posted | null): BoardProject | null {
  const project = (response?.body as { project?: unknown } | undefined)?.project
  return response?.ok === true && project_valid(project) ? project : null
}

type Posted = { ok: boolean; status: number; body: object }

async function post(pathname: string, body: object): Promise<Posted | null> {
  try {
    const response = await page_write(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(request_timeout_ms),
    })
    const parsed = (await response.json()) as unknown
    const object = typeof parsed === 'object' && parsed !== null ? parsed : {}
    return { ok: response.ok, status: response.status, body: object }
  } catch {
    return null
  }
}

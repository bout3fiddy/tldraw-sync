// A project: a name over some boards. It is a label and nothing more. It grants nothing, and a
// board in a project is the same whole board at the same address, so a link, a QR code and an
// agent's binding all outlive a move. A board is in one project or in none; a project holds
// boards, never projects.

import { assert } from './assert'
import { board_default_id, board_id_pattern, type BoardSession } from './board_session'

export type BoardProject = {
  readonly id: string
  readonly name: string
  readonly created_at_ms: number

  // Its boards in the order a page lists them, top first. A person arranges them.
  readonly boards: readonly string[]
}

// Made by the board, never chosen by a caller, like a board's own id.
export const project_id_pattern = /^[0-9a-f]{16}$/

// The project a board is in, or null for a board in none.
export function project_of(
  projects: readonly BoardProject[],
  session: string,
): BoardProject | null {
  assert(board_id_pattern.test(session), 'a board id is well formed')
  const found = projects.filter((project) => project.boards.includes(session))
  assert(found.length <= 1, 'a board is in one project at most')
  return found[0] ?? null
}

// The boards of one project as a page lists them: in the project's own order.
export function project_boards(
  project: BoardProject,
  sessions: readonly BoardSession[],
): BoardSession[] {
  const inside = project.boards.flatMap((id) => sessions.filter((session) => session.id === id))
  assert(inside.length <= project.boards.length, 'only its own boards are listed')
  return inside
}

// The boards in no project as a page lists them. `arranged` is the order a person last gave
// them; a board that order does not name is newer than it, and goes above, newest first.
// `sessions` is in registry order, oldest first.
export function boards_loose(
  projects: readonly BoardProject[],
  sessions: readonly BoardSession[],
  arranged: readonly string[],
): BoardSession[] {
  const filed = new Set(projects.flatMap((project) => project.boards))
  const loose = sessions.filter((session) => !filed.has(session.id)).reverse()
  const placed = arranged.flatMap((id) => loose.filter((session) => session.id === id))
  const listed = [...loose.filter((session) => !arranged.includes(session.id)), ...placed]
  assert(listed.length === loose.length, 'every loose board is listed once')
  return listed
}

// Whether `next` is `current` in another order: the same boards, each once.
export function boards_rearranged(current: readonly string[], next: readonly string[]): boolean {
  assert(new Set(current).size === current.length, 'a list names each board once')
  const wanted = new Set(next)
  return (
    next.length === current.length &&
    wanted.size === next.length &&
    current.every((id) => wanted.has(id))
  )
}

// Whether `projects` is a consistent filing of `ids`: distinct projects, each board listed
// and in one project at most.
export function projects_consistent(
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): boolean {
  const seen = new Set<string>()
  const filed = new Set<string>()

  for (const project of projects) {
    if (!project_id_pattern.test(project.id) || seen.has(project.id)) return false

    seen.add(project.id)

    for (const board of project.boards) {
      if (!ids.has(board) || filed.has(board) || board === board_default_id) return false

      filed.add(board)
    }
  }

  return true
}

// Whether `arranged` orders boards in no project: each listed, named once, and filed nowhere.
export function arranged_consistent(
  arranged: readonly string[],
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): boolean {
  const filed = new Set(projects.flatMap((project) => project.boards))
  return (
    new Set(arranged).size === arranged.length &&
    arranged.every((id) => ids.has(id) && !filed.has(id))
  )
}

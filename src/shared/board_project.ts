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

  // Its boards, in no order of their own: a page lists them as it lists every board.
  readonly boards: readonly string[]

  // The one board the project keeps on top, or none. Always one of `boards`.
  readonly kept: string | null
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

// The boards of one project as a page lists them: the kept board first, then newest first.
// `sessions` is in registry order, oldest first.
export function project_boards(
  project: BoardProject,
  sessions: readonly BoardSession[],
): BoardSession[] {
  assert(project.kept === null || project.boards.includes(project.kept), 'kept is its own')
  const inside = sessions.filter((session) => project.boards.includes(session.id)).reverse()
  assert(inside.length <= project.boards.length, 'only its own boards are listed')
  const kept = inside.filter((session) => session.id === project.kept)
  assert(kept.length <= 1, 'a project keeps one board on top at most')
  return [...kept, ...inside.filter((session) => session.id !== project.kept)]
}

// The boards in no project, newest first.
export function boards_loose(
  projects: readonly BoardProject[],
  sessions: readonly BoardSession[],
): BoardSession[] {
  const filed = new Set(projects.flatMap((project) => project.boards))
  const loose = sessions.filter((session) => !filed.has(session.id)).reverse()
  assert(loose.length <= sessions.length, 'loose boards are listed boards')
  return loose
}

// Whether `projects` is a consistent filing of `ids`: distinct projects, each board listed,
// in one project at most, and each kept board inside its own project.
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

    if (project.kept !== null && !project.boards.includes(project.kept)) return false
  }

  return true
}

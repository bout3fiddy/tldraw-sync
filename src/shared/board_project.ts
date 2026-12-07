// A project: a name over some boards, and over other projects. It is a label and one reach: an
// agent may ask an agent of another board in its own project, and of no board outside it. It
// grants nothing else, and a board in a project is the same whole board at the same address, so
// a link, a QR code and an agent's binding all outlive a move. A board is in one project or in
// none, and a project is in one project or at the top: work, the rowing club and fun can each be
// a project at the top, with their own projects inside, never more than a few deep.

import { assert } from './assert'
import { board_default_id, board_id_pattern, type BoardSession } from './board_session'
import { project_depth_max } from './constants'

export type BoardProject = {
  readonly id: string
  readonly name: string
  readonly created_at_ms: number

  // The project it is in. A project at the top has none, and is written as it was before
  // projects held projects.
  readonly parent?: string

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

// The projects directly in `parent`, or at the top when it is null, in the order they are kept.
export function projects_in(
  projects: readonly BoardProject[],
  parent: string | null,
): BoardProject[] {
  assert(parent === null || project_id_pattern.test(parent), 'a parent is a project id')
  const inside = projects.filter((project) => (project.parent ?? null) === parent)
  assert(!inside.some((project) => project.id === parent), 'no project is in itself')
  return inside
}

// Every project, each followed by the projects inside it: the order of a list that shows them
// all, as a menu of places does.
export function projects_ordered(projects: readonly BoardProject[]): BoardProject[] {
  const ordered: BoardProject[] = []
  const visit = (parent: string | null, depth: number) => {
    for (const project of projects_in(projects, parent)) {
      ordered.push(project)

      if (depth < project_depth_max) visit(project.id, depth + 1)
    }
  }
  visit(null, 1)
  assert(ordered.length <= projects.length, 'each project is listed once')
  assert(new Set(ordered).size === ordered.length, 'no project is listed twice')
  return ordered
}

// The project and every project inside it, at any depth, by id.
export function projects_within(projects: readonly BoardProject[], id: string): Set<string> {
  const within = new Set([id])

  // Each pass reaches one level deeper; a consistent filing is never deeper than the bound.
  for (let depth = 0; depth < project_depth_max; depth += 1) {
    for (const project of projects) {
      if (project.parent !== undefined && within.has(project.parent)) within.add(project.id)
    }
  }

  assert(within.size <= projects.length + 1, 'a project holds listed projects')
  return within
}

// The boards in a project and in every project inside it.
export function boards_within(projects: readonly BoardProject[], id: string): string[] {
  const within = projects_within(projects, id)
  const boards = projects.filter((project) => within.has(project.id)).flatMap((p) => p.boards)
  assert(new Set(boards).size === boards.length, 'a board is in one project at most')
  return boards
}

// The projects from the top down to `id`, `id` last. Empty for one not listed.
export function project_path(projects: readonly BoardProject[], id: string): BoardProject[] {
  const path: BoardProject[] = []
  let at: string | undefined = id

  while (at !== undefined && path.length <= project_depth_max) {
    const found = projects.find((project) => project.id === at)

    if (found === undefined) break

    path.unshift(found)
    at = found.parent
  }

  assert(path.length <= project_depth_max + 1, 'a path is bounded')
  return path
}

// How deep the deepest project inside `id` is, counted from `id` itself as 1.
export function project_height(projects: readonly BoardProject[], id: string): number {
  const within = projects_within(projects, id)
  assert(within.has(id), 'a project is within itself')
  const depth = (project: BoardProject) => project_path(projects, project.id).length
  const base = depth(projects.find((project) => project.id === id)!)
  const deepest = Math.max(...projects.filter((p) => within.has(p.id)).map(depth))
  assert(deepest >= base, 'a project is as deep as itself')
  return deepest - base + 1
}

// The projects without `id`: what it held goes up to the project it was in, its boards after
// that project's own, or to the top, its boards loose. No board is deleted with a project.
export function projects_removed(projects: readonly BoardProject[], id: string): BoardProject[] {
  const gone = projects.find((project) => project.id === id)

  if (gone === undefined) return [...projects]

  const lifted = projects
    .filter((project) => project.id !== id)
    .map((project) => (project.parent === id ? project_placed(project, gone.parent) : project))
  const handed = lifted.map((project) =>
    project.id === gone.parent
      ? { ...project, boards: [...project.boards, ...gone.boards] }
      : project,
  )
  assert(handed.length === projects.length - 1, 'one project is deleted')
  assert(!handed.some((project) => project.parent === id), 'nothing is left in a deleted one')
  return handed
}

// The project filed in `parent`, or at the top when it is undefined.
export function project_placed(project: BoardProject, parent: string | undefined): BoardProject {
  assert(parent !== project.id, 'no project is in itself')
  const { parent: _, ...rest } = project
  const placed: BoardProject = parent === undefined ? rest : { ...rest, parent }
  assert(placed.parent === parent, 'the project is placed where it was asked')
  return placed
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
// and in one project at most, and each project in a listed project or at the top, never inside
// itself and never deeper than the bound.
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

  return projects.every((project) => parents_reach_top(projects, project, seen))
}

// Whether a project's parents lead to the top within the bound, through listed projects.
function parents_reach_top(
  projects: readonly BoardProject[],
  project: BoardProject,
  listed: ReadonlySet<string>,
): boolean {
  assert(listed.has(project.id), 'a listed project is checked')
  let at = project.parent

  for (let depth = 1; depth <= project_depth_max; depth += 1) {
    if (at === undefined) return true

    if (!listed.has(at) || at === project.id) return false

    at = projects.find((other) => other.id === at)!.parent
  }

  return false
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

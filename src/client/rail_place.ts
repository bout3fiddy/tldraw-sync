// Where a board or a project held in the list of boards would go, as the finger moves over the
// list. The held one never leaves the list: it latches into one place after another. A board's
// place is a list of boards, a project's or the one of boards in none, and a spot in it; a
// project's place is a project, or the top, and a spot among the projects there. Each place
// counts the list without the held one.

import { assert } from '../shared/assert'
import { board_default_id } from '../shared/board_session'
import {
  board_placed,
  project_fits,
  project_of,
  project_placed_at,
  projects_in,
  type Filing,
} from '../shared/board_project'

export type Held = { readonly kind: 'board' | 'project'; readonly id: string }

export type Place = { readonly to: string | null; readonly index: number }

// What the finger is over: a board's row, a project's name, the heading over the boards in no
// project, or the empty list below everything.
export type Over =
  | { readonly kind: 'board'; readonly id: string }
  | { readonly kind: 'project'; readonly id: string }
  | { readonly kind: 'loose' }
  | { readonly kind: 'end' }

// Where the held one is now.
export function place_of(filing: Filing, held: Held): Place {
  if (held.kind === 'board') {
    const to = project_of(filing.projects, held.id)?.id ?? null
    const index = list_of(filing, to).indexOf(held.id)
    assert(index >= 0, 'a held board is listed')
    return { to, index }
  }

  const project = filing.projects.find((one) => one.id === held.id)
  assert(project !== undefined, 'a held project is listed')
  const to = project.parent ?? null
  const index = projects_in(filing.projects, to).indexOf(project)
  assert(index >= 0, 'a held project is among those of its place')
  return { to, index }
}

// The place the held one latches into with the finger over `over`, in its lower half when
// `lower`. `stand` is the project the list stands in, or null at the top. Null when there is no
// place for it there: a project inside itself or too deep, or the first board in a project.
export function place_over(
  filing: Filing,
  held: Held,
  over: Over,
  lower: boolean,
  stand: string | null,
): Place | null {
  return held.kind === 'board'
    ? board_over(filing, held.id, over, lower, stand)
    : project_over(filing, held.id, over, lower, stand)
}

function board_over(
  filing: Filing,
  id: string,
  over: Over,
  lower: boolean,
  stand: string | null,
): Place | null {
  const place = ((): Place => {
    if (over.kind === 'board') {
      assert(over.id !== id, 'the held board is not under itself')
      const to = project_of(filing.projects, over.id)?.id ?? null
      const index = without(list_of(filing, to), id).indexOf(over.id)
      assert(index >= 0, 'a board under the finger is listed')
      return { to, index: lower ? index + 1 : index }
    }

    // On a project's name, it goes in at the top.
    if (over.kind === 'project') return { to: over.id, index: 0 }

    if (over.kind === 'loose') return { to: null, index: 0 }

    return { to: stand, index: without(list_of(filing, stand), id).length }
  })()

  return id === board_default_id && place.to !== null ? null : place
}

function project_over(
  filing: Filing,
  id: string,
  over: Over,
  lower: boolean,
  stand: string | null,
): Place | null {
  const { projects } = filing
  const last = (to: string | null): Place => ({
    to,
    index: projects_in(projects, to).filter((one) => one.id !== id).length,
  })
  const place = ((): Place => {
    if (over.kind === 'project') {
      assert(over.id !== id, 'the held project is not under itself')

      // In its lower half, it goes in at the top; in its upper half, just before it.
      if (lower) return { to: over.id, index: 0 }

      const to = projects.find((one) => one.id === over.id)?.parent ?? null
      const index = projects_in(projects, to).filter((one) => one.id !== id)
      return { to, index: index.findIndex((one) => one.id === over.id) }
    }

    // Among boards, projects come before them: it goes last among the projects there.
    if (over.kind === 'board') return last(project_of(projects, over.id)?.id ?? null)

    if (over.kind === 'loose') return last(null)

    return last(stand)
  })()

  assert(place.index >= 0, 'a place is counted from the top')
  return project_fits(projects, id, place.to) ? place : null
}

// The last place in `to`, or at the top when it is null: after its boards for a board, after
// its projects for a project.
export function place_last(filing: Filing, held: Held, to: string | null): Place {
  const there =
    held.kind === 'board'
      ? list_of(filing, to)
      : projects_in(filing.projects, to).map((project) => project.id)
  return { to, index: without(there, held.id).length }
}

// The filing with the held one in `place`.
export function filing_with(filing: Filing, held: Held, place: Place): Filing {
  if (held.kind === 'board') return board_placed(filing, held.id, place.to, place.index)

  return {
    projects: project_placed_at(filing.projects, held.id, place.to, place.index),
    loose: filing.loose,
  }
}

export function places_same(a: Place, b: Place): boolean {
  return a.to === b.to && a.index === b.index
}

// The boards of `to`, or those in none, as a page lists them.
function list_of(filing: Filing, to: string | null): readonly string[] {
  if (to === null) return filing.loose

  const project = filing.projects.find((one) => one.id === to)
  assert(project !== undefined, 'a list of boards is a listed project’s')
  return project.boards
}

function without(list: readonly string[], id: string): string[] {
  return list.filter((one) => one !== id)
}

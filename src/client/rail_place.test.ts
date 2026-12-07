// Where a held board or project latches as the finger moves over the list, and what letting it
// go there files: the list as the iPad shows it, with work, the rowing club and some boards in
// none.

import { expect, test } from 'bun:test'
import type { BoardProject, Filing } from '../shared/board_project'
import { filing_with, place_last, place_of, place_over, type Held } from './rail_place'

const work = 'a000000000000001'
const rowing = 'a000000000000002'
const launch = 'a000000000000003'
const roadmap = 'b000000000000001'
const hiring = 'b000000000000002'
const regatta = 'b000000000000003'
const kitchen = 'b000000000000004'
const sketches = 'b000000000000005'

const project = (id: string, name: string, boards: string[], parent?: string): BoardProject =>
  parent === undefined
    ? { id, name, created_at_ms: 0, boards }
    : { id, name, created_at_ms: 0, boards, parent }

const filing: Filing = {
  projects: [
    project(work, 'Work', [roadmap, hiring]),
    project(rowing, 'Rowing club', [regatta]),
    project(launch, 'Launch', [], work),
  ],
  loose: [kitchen, sketches, 'default'],
}

const board = (id: string): Held => ({ kind: 'board', id })
const held_project = (id: string): Held => ({ kind: 'project', id })

test('a board latches beside a board, into a project by its name, or below all', () => {
  const held = board(kitchen)
  expect(place_of(filing, held)).toEqual({ to: null, index: 0 })

  // Over Hiring plan: its upper half is before it, its lower half after it.
  expect(place_over(filing, held, { kind: 'board', id: hiring }, false, null)).toEqual({
    to: work,
    index: 1,
  })
  expect(place_over(filing, held, { kind: 'board', id: hiring }, true, null)).toEqual({
    to: work,
    index: 2,
  })

  // Counted without itself: below Sketches in its own list is the second place, not the third.
  expect(place_over(filing, held, { kind: 'board', id: sketches }, true, null)).toEqual({
    to: null,
    index: 1,
  })

  // On a project's name, either half, it goes in at the top.
  expect(place_over(filing, held, { kind: 'project', id: rowing }, false, null)).toEqual({
    to: rowing,
    index: 0,
  })
  expect(place_over(filing, held, { kind: 'loose' }, true, null)).toEqual({ to: null, index: 0 })
  expect(place_over(filing, held, { kind: 'end' }, true, null)).toEqual({ to: null, index: 2 })

  // Standing in Work, below everything is the end of Work's boards.
  expect(place_over(filing, held, { kind: 'end' }, true, work)).toEqual({ to: work, index: 2 })

  const placed = filing_with(filing, held, { to: work, index: 1 })
  expect(placed.projects[0]!.boards).toEqual([roadmap, kitchen, hiring])
  expect(placed.loose).toEqual([sketches, 'default'])
  expect(place_of(placed, held)).toEqual({ to: work, index: 1 })
})

test('the first board only ever moves among the boards in no project', () => {
  const held = board('default')
  expect(place_over(filing, held, { kind: 'project', id: work }, true, null)).toBeNull()
  expect(place_over(filing, held, { kind: 'board', id: roadmap }, true, null)).toBeNull()
  expect(place_over(filing, held, { kind: 'board', id: kitchen }, false, null)).toEqual({
    to: null,
    index: 0,
  })
})

test('a project latches before a project, into one, or last among projects', () => {
  const held = held_project(rowing)
  expect(place_of(filing, held)).toEqual({ to: null, index: 1 })

  // Upper half of Work's name: before Work. Lower half: inside Work, at the top.
  expect(place_over(filing, held, { kind: 'project', id: work }, false, null)).toEqual({
    to: null,
    index: 0,
  })
  expect(place_over(filing, held, { kind: 'project', id: work }, true, null)).toEqual({
    to: work,
    index: 0,
  })

  // Over Work's boards, it goes last among Work's projects, which come before its boards.
  expect(place_over(filing, held, { kind: 'board', id: roadmap }, false, null)).toEqual({
    to: work,
    index: 1,
  })

  // Over the boards in none, last at the top.
  expect(place_over(filing, held, { kind: 'board', id: kitchen }, false, null)).toEqual({
    to: null,
    index: 1,
  })

  const inside = filing_with(filing, held, { to: work, index: 0 })
  const moved = inside.projects.find((one) => one.id === rowing)!
  expect(moved.parent).toBe(work)
  expect(moved.boards).toEqual([regatta])
  expect(place_of(inside, held)).toEqual({ to: work, index: 0 })
  expect(place_of(inside, held_project(launch))).toEqual({ to: work, index: 1 })

  const first = filing_with(filing, held, { to: null, index: 0 })
  expect(first.projects.filter((one) => one.parent === undefined).map((one) => one.id)).toEqual([
    rowing,
    work,
  ])
})

test('a project has no place inside itself, nor deeper than the bound', () => {
  // Work, holding Launch, cannot go into Launch.
  const held = held_project(work)
  expect(place_over(filing, held, { kind: 'project', id: launch }, true, null)).toBeNull()

  // Four deep is the bound: Rowing club, four deep with what it holds, cannot go into Work.
  const deep = 'a000000000000004'
  const deeper = 'a000000000000005'
  const nested: Filing = {
    projects: [
      project(work, 'Work', []),
      project(rowing, 'Rowing club', []),
      project(launch, 'Launch', [], rowing),
      project(deep, 'Deep', [], launch),
      project(deeper, 'Deeper', [], deep),
    ],
    loose: [],
  }
  expect(place_over(nested, held_project(rowing), { kind: 'project', id: work }, true, null))
    .toBeNull()
  expect(place_over(nested, held_project(rowing), { kind: 'project', id: work }, false, null))
    .toEqual({ to: null, index: 0 })
  expect(place_over(nested, held_project(deep), { kind: 'project', id: work }, true, null))
    .toEqual({ to: work, index: 0 })
})

test('the last place in a project: after its boards for a board, its projects for one', () => {
  expect(place_last(filing, board(kitchen), work)).toEqual({ to: work, index: 2 })
  expect(place_last(filing, board(roadmap), work)).toEqual({ to: work, index: 1 })
  expect(place_last(filing, held_project(rowing), work)).toEqual({ to: work, index: 1 })
  expect(place_last(filing, held_project(rowing), null)).toEqual({ to: null, index: 1 })
})

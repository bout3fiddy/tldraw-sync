// Projects inside projects: work, the rowing club and fun at the top, each with projects of its
// own. These hold what nesting promises: a project is never inside itself nor deeper than the
// bound, a move on old news is refused, deleting a project hands what it held up a level and
// deletes no board, and a registry with nesting is one an older daemon refuses to rewrite.

import { expect, test } from 'bun:test'
import { boards_within } from '../shared/board_project'
import { project_depth_max } from '../shared/constants'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry, registry_encode, registry_read } from './board_registry'
import { envelope_decode, envelope_encode, StorageError } from './storage'

function fixture() {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  return { env, registry }
}

function project(registry: BoardRegistry, name: string, parent: string | null = null) {
  const result = registry.project_create(name, parent)

  if (result.kind !== 'project') throw Error(result.kind)

  return result.project.id
}

function board(registry: BoardRegistry, name: string, project: string | null = null) {
  const result = registry.create(name, undefined, project)

  if (result.kind !== 'created') throw Error(result.kind)

  return result.session.id
}

const parent_of = (registry: BoardRegistry, id: string) =>
  registry.project_find(id)?.parent ?? null

function payload(bytes: Uint8Array): Record<string, any> {
  const decoded = envelope_decode(bytes, 'registry')

  if (!decoded.ok) throw Error(decoded.reason)

  return JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
}

test('a project holds projects, never itself, and never deeper than the bound', () => {
  const { registry } = fixture()
  const work = project(registry, 'Work')
  const tempo = project(registry, 'Tempo')
  const rowing = project(registry, 'Rowing club')
  const crew = project(registry, 'Crew lineups', rowing)
  expect(parent_of(registry, crew)).toBe(rowing)

  expect(registry.project_move(tempo, work, null)).toMatchObject({ project: { parent: work } })
  expect(registry.project_move(tempo, work, null)).toEqual({ kind: 'stale' })
  expect(registry.project_move(rowing, rowing, null)).toEqual({ kind: 'inside' })
  expect(registry.project_move(rowing, crew, null)).toEqual({ kind: 'inside' })
  expect(registry.project_move(crew, null, rowing)).toMatchObject({ project: { id: crew } })
  expect('parent' in registry.project_find(crew)!).toBe(false)

  // A chain as deep as it may go takes no project below it, made or moved there.
  let deepest = rowing

  for (let depth = 2; depth <= project_depth_max; depth += 1) {
    deepest = project(registry, `Level ${depth}`, deepest)
  }

  expect(registry.project_create('Too deep', deepest)).toEqual({ kind: 'too_deep' })
  expect(registry.project_move(tempo, deepest, work)).toEqual({ kind: 'too_deep' })

  // Nor may a project go where what it holds would end up too deep.
  const two_high = project(registry, 'Regatta')
  project(registry, 'Heats', two_high)
  const above = registry.project_find(deepest)!.parent!
  expect(registry.project_move(two_high, above, null)).toEqual({ kind: 'too_deep' })
  expect(registry.project_create('Nowhere', 'f'.repeat(16))).toEqual({ kind: 'not_found' })
  expect(registry.project_move(two_high, 'f'.repeat(16), null)).toEqual({ kind: 'not_found' })
  registry.destroy()
})

test('deleting a project hands its boards and projects to the one it was in', () => {
  const { registry } = fixture()
  const rowing = project(registry, 'Rowing club')
  const own = board(registry, 'Club notes', rowing)
  const crew = project(registry, 'Crew lineups', rowing)
  const eight = board(registry, 'Novice eight', crew)
  const heats = project(registry, 'Heats', crew)
  const before = registry.list()

  expect(registry.project_remove(crew, 'Crew lineups')).toBe('removed')
  expect(registry.project_find(rowing)!.boards).toEqual([own, eight])
  expect(parent_of(registry, heats)).toBe(rowing)

  // At the top, what it held goes to the top, and its boards are loose.
  expect(registry.project_remove(rowing, 'Rowing club')).toBe('removed')
  expect('parent' in registry.project_find(heats)!).toBe(false)
  expect(registry.projects().some((one) => one.boards.includes(eight))).toBe(false)
  expect(registry.list()).toEqual(before)
  registry.destroy()
})

test('nesting survives a restart in a format an older daemon refuses, and leaves no trace', () => {
  const { env, registry } = fixture()
  const work = project(registry, 'Work')
  const tempo = project(registry, 'Tempo', work)
  board(registry, 'FastBridge', tempo)
  const flat = payload(env.disk.read('sessions.registry')!)
  expect(flat.format).toBe('tldraw-sync.sessions.v10')
  expect(flat.projects[0]).toMatchObject({ id: tempo, parent: work })
  const saved = registry.projects()
  registry.close()

  const reopened = BoardRegistry.open(env)
  expect(reopened.projects()).toEqual(saved)

  // With no project inside another, the file is in the projects format, as before nesting.
  expect(reopened.project_move(tempo, null, work)).toMatchObject({ project: { id: tempo } })
  const after = payload(env.disk.read('sessions.registry')!)
  expect(after.format).toBe('tldraw-sync.sessions.v9')
  expect(after.projects.every((one: object) => Object.keys(one).length === 4)).toBe(true)
  reopened.destroy()
})

test('a parent that is unknown, inside itself, too deep or in the old format is damage', () => {
  const board_id = 'aaaaaaaaaa000001'
  const state = registry_read(
    registry_encode({
      sessions: [
        { id: 'default', name: null, named_by: null, created_at_ms: 0 },
        { id: board_id, name: 'FastBridge', named_by: 'person', created_at_ms: 1 },
      ],
      owners: new Map(),
      allocation: { serial: 1, legacy: [] },
      pending: null,
    }),
  )
  const a = { id: 'a'.repeat(16), name: 'Work', created_at_ms: 2, boards: [board_id] }
  const b = { id: 'b'.repeat(16), name: 'Tempo', created_at_ms: 3, parent: a.id, boards: [] }
  const encode = (projects: object[], format = 'tldraw-sync.sessions.v10') => {
    const json = payload(registry_encode({ ...state, projects: [a] }))
    json.projects = projects
    json.format = format
    const bytes = new TextEncoder().encode(JSON.stringify(json))
    return envelope_encode({ kind: 'registry', label: '-', payload: bytes })
  }

  expect(registry_read(encode([a, b]))).toMatchObject({ projects: [a, b] })

  const chain = Array.from({ length: project_depth_max + 1 }, (_, n) => ({
    id: n.toString(16).repeat(16),
    name: `P${n}`,
    created_at_ms: n,
    ...(n === 0 ? {} : { parent: (n - 1).toString(16).repeat(16) }),
    boards: [],
  }))
  const damaged = [
    [a, { ...b, parent: 'c'.repeat(16) }],
    [a, { ...b, parent: b.id }],
    [{ ...a, parent: b.id }, b],
    [a, { ...b, parent: 'Work' }],
    chain,
  ]

  for (const projects of damaged) {
    expect(() => registry_read(encode(projects))).toThrow(StorageError)
  }

  expect(() => registry_read(encode([a, b], 'tldraw-sync.sessions.v9'))).toThrow(StorageError)
  expect(registry_read(encode(chain.slice(0, project_depth_max)))).toMatchObject({})
})

test('a project is put at a place among the projects of one place, with all it holds', () => {
  const { registry } = fixture()
  const work = project(registry, 'Work')
  const rowing = project(registry, 'Rowing club')
  const fun = project(registry, 'Fun')
  const crew = project(registry, 'Crew lineups', rowing)
  const top = () => registry.projects().filter((one) => one.parent === undefined).map((p) => p.id)
  const inside = (id: string) =>
    registry.projects().filter((one) => one.parent === id).map((p) => p.id)

  // A new project stands first, where the list of boards names it.
  expect(top()).toEqual([fun, rowing, work])

  // Rearranged at the top, counted without itself.
  expect(registry.project_move(work, null, null, 1)).toMatchObject({ kind: 'project' })
  expect(top()).toEqual([fun, work, rowing])
  expect(registry.project_move(fun, null, null, 3)).toEqual({ kind: 'stale' })

  // Into another project at a place, and out again at a place.
  expect(registry.project_move(work, rowing, null, 0)).toMatchObject({
    project: { parent: rowing },
  })
  expect(inside(rowing)).toEqual([work, crew])
  expect(registry.project_move(work, null, rowing, 1)).toMatchObject({ kind: 'project' })
  expect(top()).toEqual([fun, work, rowing])
  expect(registry.project_move(rowing, crew, null, 0)).toEqual({ kind: 'inside' })
  expect(registry.project_move(rowing, null, work, 0)).toEqual({ kind: 'stale' })
  registry.destroy()
})

test('a project lists its own boards first, then those of the projects in it, as made', () => {
  const { registry } = fixture()
  const work = project(registry, 'Work')
  const tempo = project(registry, 'Tempo', work)
  const bridge = board(registry, 'FastBridge', tempo)
  const roadmap = board(registry, 'Roadmap', work)

  // Tempo is newer, so kept first, yet Work's own board comes before Tempo's.
  expect(registry.projects().map((one) => one.id)).toEqual([tempo, work])
  expect(boards_within(registry.projects(), work)).toEqual([roadmap, bridge])
  expect(boards_within(registry.projects(), tempo)).toEqual([bridge])
  registry.destroy()
})

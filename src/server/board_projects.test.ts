// Projects in the registry: a name over some boards, saved with them in one file. These hold
// the promises a project makes: it files a board in one place at most, it never deletes one,
// a change made on old news is refused, and a file from before projects reads as it did.

import { expect, test } from 'bun:test'
import { board_projects_count_max } from '../shared/constants'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { BoardRegistry, registry_encode, registry_read } from './board_registry'
import { envelope_decode, envelope_encode, StorageError } from './storage'

function fixture() {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  return { env, registry }
}

function board(registry: BoardRegistry, name: string, project: string | null = null) {
  const result = registry.create(name, undefined, project)

  if (result.kind !== 'created') throw Error(result.kind)

  return result.session.id
}

function project(registry: BoardRegistry, name: string) {
  const result = registry.project_create(name)

  if (result.kind !== 'project') throw Error(result.kind)

  return result.project.id
}

const board_id = 'aaaaaaaaaa000001'

const filed = (registry: BoardRegistry, id: string) =>
  registry.projects().find((candidate) => candidate.boards.includes(id))?.id ?? null

test('a board is filed in one project at most, and a move on old news is refused', () => {
  const { registry } = fixture()
  const tempo = project(registry, 'Tempo')
  const other = project(registry, 'AI SOC')
  const bridge = board(registry, 'FastBridge', tempo)
  const loose = board(registry, 'testing board')
  expect(filed(registry, bridge)).toBe(tempo)
  expect(filed(registry, loose)).toBeNull()

  expect(registry.board_move(loose, tempo, null).kind).toBe('moved')
  expect(registry.board_move(loose, other, null)).toEqual({ kind: 'stale' })
  expect(filed(registry, loose)).toBe(tempo)
  expect(registry.board_move(loose, other, tempo).kind).toBe('moved')
  expect(registry.projects().filter((p) => p.boards.includes(loose))).toHaveLength(1)
  expect(registry.board_move(loose, null, other)).toEqual({ kind: 'moved', project: null })
  expect(filed(registry, loose)).toBeNull()

  expect(registry.board_move('ffffffffffffffff', tempo, null)).toEqual({ kind: 'not_found' })
  expect(registry.board_move(bridge, 'ffffffffffffffff', tempo)).toEqual({ kind: 'not_found' })
  expect(registry.board_move('default', tempo, null)).toEqual({ kind: 'home' })
  expect(filed(registry, bridge)).toBe(tempo)
  registry.destroy()
})

test('boards are listed in the order a person gave, and old news rearranges nothing', () => {
  const { env, registry } = fixture()
  const tempo = project(registry, 'Tempo')
  const names = ['A', 'B', 'C'] as const
  const [a, b, c] = names.map((name) => board(registry, name, tempo)) as [string, string, string]
  const [x, y] = [board(registry, 'X'), board(registry, 'Y')] as const

  // A new board goes on top of its project.
  expect(registry.project_find(tempo)?.boards).toEqual([c, b, a])
  expect(registry.board_order(tempo, [a, c, b])).toBe('ordered')
  expect(registry.board_order(tempo, [a, c])).toBe('stale')
  expect(registry.board_order(tempo, [a, c, c])).toBe('stale')
  expect(registry.board_order(tempo, [a, c, x])).toBe('stale')
  expect(registry.board_order('ffffffffffffffff', [a])).toBe('not_found')
  expect(registry.project_find(tempo)?.boards).toEqual([a, c, b])

  // The boards in no project are arranged the same way, the first board among them.
  expect(registry.loose_order()).toEqual([])
  expect(registry.board_order(null, [x, y])).toBe('stale')
  expect(registry.board_order(null, [x, 'default', y])).toBe('ordered')
  expect(registry.loose_order()).toEqual([x, 'default', y])

  // A board that is filed or deleted leaves the loose order; one set loose is not in it.
  registry.board_move(x, tempo, null)
  expect(registry.project_find(tempo)?.boards).toEqual([x, a, c, b])
  expect(registry.remove(y)).toBe('removed')
  expect(registry.loose_order()).toEqual(['default'])
  registry.board_move(x, null, tempo)
  expect(registry.loose_order()).toEqual(['default'])
  registry.close()

  const reopened = BoardRegistry.open(env)
  expect(reopened.project_find(tempo)?.boards).toEqual([a, c, b])
  expect(reopened.loose_order()).toEqual(['default'])
  reopened.destroy()
})

test('deleting a project sets its boards loose and deletes none', () => {
  const { registry } = fixture()
  const tempo = project(registry, 'Tempo')
  const bridge = board(registry, 'FastBridge', tempo)
  const before = registry.list()
  expect(registry.project_remove(tempo, 'Old name')).toBe('stale')
  expect(registry.project_find(tempo)).not.toBeNull()
  expect(registry.project_remove(tempo, 'Tempo')).toBe('removed')
  expect(registry.project_remove(tempo, 'Tempo')).toBe('not_found')
  expect(registry.list()).toEqual(before)
  expect(registry.find(bridge)?.name).toBe('FastBridge')
  expect(registry.board(bridge).kind).toBe('board')
  registry.destroy()
})

test('projects are bounded, named cleanly and renamed in place', () => {
  const { registry } = fixture()
  const ids = Array.from({ length: board_projects_count_max }, (_, n) => project(registry, `P${n}`))
  expect(new Set(ids).size).toBe(board_projects_count_max)
  expect(registry.project_create('One more')).toEqual({ kind: 'full' })
  expect(() => registry.project_create('two\nlines')).toThrow('clean')
  expect(registry.project_rename(ids[0]!, 'Tempo')).toMatchObject({ project: { name: 'Tempo' } })
  expect(registry.project_rename('ffffffffffffffff', 'X')).toEqual({ kind: 'not_found' })
  registry.destroy()
})

test('projects survive a restart, and a registry without them is the file it always was', () => {
  const { env, registry } = fixture()
  const plain = env.disk.read('sessions.registry')!
  const tempo = project(registry, 'Tempo')
  const bridge = board(registry, 'FastBridge', tempo)
  registry.board_order(null, ['default'])
  const saved = registry.projects()
  registry.close()

  const reopened = BoardRegistry.open(env)
  expect(reopened.projects()).toEqual(saved)
  expect(reopened.remove(bridge)).toBe('removed')
  expect(reopened.project_remove(tempo, 'Tempo')).toBe('removed')
  expect(reopened.board_order(null, ['default'])).toBe('ordered')
  expect(reopened.remove('default')).toBe('removed')
  expect(reopened.loose_order()).toEqual([])

  // With no projects and no order left, a daemon from before them can read the file again.
  const payload = (bytes: Uint8Array) => {
    const decoded = envelope_decode(bytes, 'registry')

    if (!decoded.ok) throw Error(decoded.reason)

    return JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as Record<string, unknown>
  }
  const after = payload(env.disk.read('sessions.registry')!)
  expect(after.format).toBe(payload(plain).format)
  expect('projects' in after || 'base' in after).toBe(false)
  reopened.destroy()
})

test('a registry holding projects is one an older daemon refuses, and damage is not read', () => {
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
  const project = { id: 'b'.repeat(16), name: 'Tempo', created_at_ms: 2, boards: [board_id] }
  type Json = Record<string, unknown>
  const encode = (projects: unknown[], change: (json: Json) => void = () => {}) => {
    const good = registry_encode({ ...state, projects: [project] })
    const decoded = envelope_decode(good, 'registry')

    if (!decoded.ok) throw Error(decoded.reason)

    const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
    json.projects = projects
    change(json)
    const payload = new TextEncoder().encode(JSON.stringify(json))
    return envelope_encode({ kind: 'registry', label: '-', payload })
  }

  const read = registry_read(encode([project], (json) => (json.arranged = ['default'])))
  expect(read).toMatchObject({ projects: [project], arranged: ['default'] })

  const damaged: unknown[][] = [
    [],
    [project, project],
    [{ ...project, boards: ['c'.repeat(16)] }],
    [{ ...project, kept: null }],
    [{ ...project, boards: ['default'] }],
    [{ ...project, name: 'two\nlines' }],
    [{ ...project, extra: true }],
    [project, { ...project, id: 'c'.repeat(16) }],
  ]

  for (const projects of damaged) {
    expect(() => registry_read(encode(projects))).toThrow(StorageError)
  }

  // An order names loose, listed boards, each once.
  for (const arranged of [[board_id], ['default', 'default'], ['c'.repeat(16)], 'default', [1]]) {
    const bad = encode([project], (json) => (json.arranged = arranged))
    expect(() => registry_read(bad)).toThrow(StorageError)
  }

  // The older formats never carried projects: finding them there is damage, not data.
  const smuggled = encode([project], (json) => {
    json.format = json.base
    delete json.base
  })
  expect(() => registry_read(smuggled)).toThrow(StorageError)
  const unbased = encode([project], (json) => {
    json.base = 'tldraw-sync.sessions.v9'
  })
  expect(() => registry_read(unbased)).toThrow(StorageError)
})

test('the first projects format reads into the order it showed: kept, then newest first', () => {
  const ids = ['aaaaaaaaaa000001', 'aaaaaaaaaa000002', 'aaaaaaaaaa000003']
  const sessions = ids.map((id, n) => ({
    id,
    name: `B${n}`,
    named_by: 'person' as const,
    created_at_ms: n + 1,
  }))
  const state = {
    sessions: [{ id: 'default', name: null, named_by: null, created_at_ms: 0 }, ...sessions],
    owners: new Map(),
    allocation: { serial: 3, legacy: [] },
    pending: null,
  }
  const project = { id: 'b'.repeat(16), name: 'Tempo', created_at_ms: 2, boards: ids }
  const old = (kept: unknown, change: (json: Record<string, unknown>) => void = () => {}) => {
    const decoded = envelope_decode(registry_encode({ ...state, projects: [project] }), 'registry')

    if (!decoded.ok) throw Error(decoded.reason)

    const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
    json.format = 'tldraw-sync.sessions.v8'
    json.projects = [{ ...project, kept }]
    change(json)
    const payload = new TextEncoder().encode(JSON.stringify(json))
    return envelope_encode({ kind: 'registry', label: '-', payload })
  }

  expect(registry_read(old(null)).projects?.[0]?.boards).toEqual([...ids].reverse())
  expect(registry_read(old(ids[0])).projects?.[0]?.boards).toEqual([ids[0]!, ids[2]!, ids[1]!])
  expect(registry_read(old(ids[0])).projects?.[0]).not.toHaveProperty('kept')
  expect(() => registry_read(old('c'.repeat(16)))).toThrow(StorageError)
  expect(() => registry_read(old(null, (json) => (json.arranged = [])))).toThrow(StorageError)
  expect(() => registry_read(old(undefined))).toThrow(StorageError)
})

test('a board is put at a place in its own list or another, as a page lists it', () => {
  const { registry } = fixture()
  const tempo = project(registry, 'Tempo')
  const other = project(registry, 'AI SOC')
  const [a, b] = [board(registry, 'A', tempo), board(registry, 'B', tempo)] as const
  const [x, y] = [board(registry, 'X'), board(registry, 'Y')] as const
  expect(registry.project_find(tempo)?.boards).toEqual([b, a])

  // Into another list at a place, counted without it: between B and A.
  expect(registry.board_move(x, tempo, null, 1)).toMatchObject({ kind: 'moved' })
  expect(registry.project_find(tempo)?.boards).toEqual([b, x, a])

  // Within its own list, which rearranges it; past the end is old news.
  expect(registry.board_move(x, tempo, tempo, 2)).toMatchObject({ kind: 'moved' })
  expect(registry.project_find(tempo)?.boards).toEqual([b, a, x])
  expect(registry.board_move(x, tempo, tempo, 3)).toEqual({ kind: 'stale' })
  expect(registry.board_move(x, other, tempo, 1)).toEqual({ kind: 'stale' })
  expect(registry.board_move(x, other, null, 0)).toEqual({ kind: 'stale' })

  // Out to the boards in none, which are then kept in the order the page showed, newest first.
  expect(registry.board_move(a, null, tempo, 1)).toMatchObject({ kind: 'moved', project: null })
  expect(registry.loose_order()).toEqual([y, a, 'default'])
  expect(registry.board_move('default', null, null, 0)).toMatchObject({ kind: 'moved' })
  expect(registry.loose_order()).toEqual(['default', y, a])
  expect(registry.board_move('default', tempo, null, 0)).toEqual({ kind: 'home' })
  expect(registry.board_move('default', null, null)).toEqual({ kind: 'home' })
  registry.destroy()
})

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

test('a project keeps only one of its own boards, and lets it go when it leaves', () => {
  const { registry } = fixture()
  const tempo = project(registry, 'Tempo')
  const map = board(registry, 'Tempo map', tempo)
  const loose = board(registry, 'testing board')
  expect(registry.project_keep(tempo, loose)).toEqual({ kind: 'stale' })
  expect(registry.project_keep(tempo, map).kind).toBe('project')
  expect(registry.project_find(tempo)?.kept).toBe(map)

  registry.board_move(map, null, tempo)
  expect(registry.project_find(tempo)).toMatchObject({ kept: null, boards: [] })

  registry.board_move(map, tempo, null)
  registry.project_keep(tempo, map)
  expect(registry.remove(map)).toBe('removed')
  expect(registry.project_find(tempo)).toMatchObject({ kept: null, boards: [] })
  registry.destroy()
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
  registry.project_keep(tempo, bridge)
  const saved = registry.projects()
  registry.close()

  const reopened = BoardRegistry.open(env)
  expect(reopened.projects()).toEqual(saved)
  expect(reopened.remove(bridge)).toBe('removed')
  expect(reopened.project_remove(tempo, 'Tempo')).toBe('removed')

  // With no projects left, a daemon from before projects can read the file again.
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
    const good = registry_encode({ ...state, projects: [{ ...project, kept: null }] })
    const decoded = envelope_decode(good, 'registry')

    if (!decoded.ok) throw Error(decoded.reason)

    const json = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
    json.projects = projects
    change(json)
    const payload = new TextEncoder().encode(JSON.stringify(json))
    return envelope_encode({ kind: 'registry', label: '-', payload })
  }

  const read = registry_read(encode([{ ...project, kept: board_id }]))
  expect(read.projects).toEqual([{ ...project, kept: board_id }])

  const damaged: unknown[][] = [
    [],
    [{ ...project, kept: null }, { ...project, kept: null }],
    [{ ...project, kept: null, boards: ['c'.repeat(16)] }],
    [{ ...project, kept: 'c'.repeat(16) }],
    [{ ...project, kept: null, boards: ['default'] }],
    [{ ...project, kept: null, name: 'two\nlines' }],
    [{ ...project, kept: null, extra: true }],
    [
      { ...project, kept: null },
      { ...project, id: 'c'.repeat(16), kept: null },
    ],
  ]

  for (const projects of damaged) {
    expect(() => registry_read(encode(projects))).toThrow(StorageError)
  }

  // The older formats never carried projects: finding them there is damage, not data.
  const smuggled = encode([{ ...project, kept: null }], (json) => {
    json.format = json.base
    delete json.base
  })
  expect(() => registry_read(smuggled)).toThrow(StorageError)
  const unbased = encode([{ ...project, kept: null }], (json) => {
    json.base = 'tldraw-sync.sessions.v8'
  })
  expect(() => registry_read(unbased)).toThrow(StorageError)
})

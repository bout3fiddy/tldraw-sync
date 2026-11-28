import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Board } from '../src/server/board'
import { BoardRegistry } from '../src/server/board_registry'
import { disk_open, session_storage } from '../src/server/storage'
import { machine_key } from '../src/server/whiteboard_keys'
import { time_real } from '../src/shared/time'

const generation = `n1-${'a'.repeat(32)}`
const marker = Buffer.from(`${generation}\n`)

// Seed an already-native default board and a bound board in the pre-fence registry format.
// There is no converter here. Native adoption may change the registry, not its identities.
function fixture(run: (root: string, env: ReturnType<typeof environment>, id: string) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-registry-'))

  try {
    const env = environment(root)
    machine_key(env.disk)
    Board.initialize_native(env.disk, env.id_create(), env.id_create())
    const prior = BoardRegistry.open(env)
    const link = prior.link('host-one', true)

    if (link.kind !== 'created') throw Error(link.kind)

    prior.rename(link.session.id, 'Untouched')
    prior.close()
    env.disk.write_atomic('native.generation', marker)
    run(root, env, link.session.id)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function environment(root: string) {
  let serial = 0
  return {
    time: time_real,
    disk: disk_open(root),
    ...session_storage(root),
    id_create: () => (++serial).toString(16).padStart(16, '0'),
  }
}

test('adopting native journals keeps the owner, keys, names, allocation and both journals', () => {
  fixture((root, env, id) => {
    const board = env.disk_board(id)
    const saved = () => [
      env.disk.read('whiteboard.key'),
      env.disk.read('native.journal'),
      board.read('native.journal'),
      board.read('board.snapshot'),
    ]
    const before = saved()
    const registry = BoardRegistry.open(env)
    expect(registry.generation).toBe(generation)
    expect(registry.owner(id)).toBe('host-one')
    expect(registry.link('host-one')).toMatchObject({ session: { id, name: 'Untouched' } })
    expect(saved()).toEqual(before)

    for (const result of [registry.create(null), registry.link('another')]) {
      if (result.kind !== 'created') throw Error(result.kind)

      expect(result.session.id).not.toBe(id)
      expect(env.disk_board(result.session.id).read('native.journal')).not.toBeNull()
    }

    registry.remove('default')
    registry.close()
    const again = BoardRegistry.open(env)
    expect(again.list()).toHaveLength(3)
    expect(again.list()[0]?.id).toBe(id)
    expect(again.generation).toBe(generation)
    again.close()
    fs.unlinkSync(path.join(root, 'native.generation'))
    expect(() => BoardRegistry.open(env)).toThrow('marker')
  })
})

for (const file of ['native.journal', 'board.snapshot', 'cleaned.state'] as const) {
  test(`adoption refuses missing native data or a mixed board (${file}) before writing`, () => {
    fixture((root, env, id) => {
      const board_file = path.join(root, 'sessions', id, file)

      if (file === 'cleaned.state') fs.writeFileSync(board_file, 'legacy')
      else fs.unlinkSync(board_file)

      const saved = () => [env.disk.read('sessions.registry'), env.disk.read('board.snapshot')]
      const before = saved()
      expect(() => BoardRegistry.open(env)).toThrow()
      expect(saved()).toEqual(before)
    })
  })
}

test('a fenced board with damaged or missing data never opens as empty or legacy', () => {
  fixture((root, env, id) => {
    const registry = BoardRegistry.open(env)
    const board = env.disk_board(id)

    for (const name of ['native.journal', 'board.snapshot'] as const) {
      const file = path.join(root, 'sessions', id, name)
      const good = fs.readFileSync(file)

      for (const damaged of [true, false]) {
        if (damaged) fs.writeFileSync(file, 'broken')
        else fs.unlinkSync(file)

        const saved = () => [board.read('native.journal'), board.read('board.snapshot')]
        const before = saved()
        expect(registry.board(id).kind).toBe('damaged')
        expect(saved()).toEqual(before)
      }

      fs.writeFileSync(file, good)
    }

    expect(registry.board(id).kind).toBe('board')
    registry.close()
  })
})

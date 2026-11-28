// Seed a fresh native room with one synthetic season drawing for the browser journey.
import { createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID } from '@tldraw/tlschema'
import type { TLPage } from '@tldraw/tlschema'
import { binding_install } from '../../src/cli/whiteboard_file'
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { BoardRegistry } from '../../src/server/board_registry'
import { scene_parse } from '../../src/server/scene_proposal'
import { scene_records } from '../../src/server/scene_records'
import { disk_open, envelope_encode, session_storage } from '../../src/server/storage'
import { machine_key } from '../../src/server/whiteboard_keys'
import { time_real } from '../../src/shared/time'
import { answers } from './interactive-authoring/answers'
import { scene_controlled } from '../../src/simulation/test_sketch'

const root = process.argv[2]

if (!root) throw new Error('Expected a new fixture directory.')

// Never open or replace an existing board.
mkdirSync(root, { mode: 0o700 })
const storage = session_storage(root)
const disk = disk_open(root)
const registry = BoardRegistry.open({
  disk,
  ...storage,
  time: time_real,
  id_create: () => randomBytes(8).toString('hex'),
})

try {
  const key = machine_key(disk)
  const linked = registry.link('native-views-test')

  if (linked.kind !== 'created') throw new Error(`Fixture link failed: ${linked.kind}`)

  const session = linked.session.id

  if (process.argv[3] === '--unmarked') {
    const owner = 'native-views-test'
    binding_install(path.join(root, 'old.binding'), {
      owner,
      session,
      token: registry.credential(key, 'host', session, owner),
    })
  }

  const drawing = scene_controlled('0'.repeat(16), 0, session)
  const answer = answers.find((candidate) => candidate.name === process.argv[3])

  if (answer?.form === 'drawing') {
    Object.assign(drawing, { controls: answer.controls, elements: answer.elements })
  }

  const parsed = scene_parse(drawing)

  if (!parsed.ok) throw new Error(parsed.message)

  const when = (control: string, value: string) => [{ control, values: [value] }]
  const season = (shown: string, tapped: string) => ({
    visible_when: when('season', shown),
    on_tap: { control: 'season', value: tapped },
  })
  const views = new Map<string, object>([
    ['shape:scene-sun', season('summer', 'winter')],
    ['shape:scene-snow', season('winter', 'summer')],
    ['shape:scene-note', { visible_when: when('labels', 'on') }],
    ['shape:scene-crane', { visible_when: when('stage', 'build') }],
  ])

  if (answer?.form === 'drawing') {
    views.clear()

    for (const { id, visible_when, on_tap } of answer.elements) {
      if (visible_when || on_tap)
        views.set(`shape:scene-${id}`, {
          ...(visible_when ? { visible_when } : {}),
          ...(on_tap ? { on_tap } : {}),
        })
    }
  }

  const records = [
    DocumentRecordType.create({ id: TLDOCUMENT_ID, meta: { view_controls: drawing.controls } }),
    PageRecordType.create({
      id: PageRecordType.createId('page'),
      name: 'Seasons',
      index: 'a1' as TLPage['index'],
    }),
    ...scene_records(parsed.proposal.elements).map((record) => {
      const view = views.get(record.id)
      return view ? { ...record, meta: { view } } : record
    }),
  ]
  const snapshot = {
    clock: 1,
    schema: createTLSchema().serialize(),
    documents: records.map((state) => ({ state, lastChangedClock: 1 })),
  }
  const payload = new TextEncoder().encode(JSON.stringify(snapshot))
  storage.disk_board(session).write_atomic(
    'board.snapshot',
    envelope_encode({
      kind: 'board',
      label: '-',
      payload,
    }),
  )

  if (process.argv[3] !== '--unmarked') {
    disk.write_atomic('native.generation', Buffer.from(`n1-${randomBytes(16).toString('hex')}`))
  }

  console.log(JSON.stringify({ session }))
} finally {
  registry.close()
}

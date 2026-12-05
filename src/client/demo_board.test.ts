// A board kept as a file is read whole and checked before any of it is shown: nothing of a file
// that fails is used, and a picture comes only from the board's own folder.

import { expect, test } from 'bun:test'
import type { TLAsset } from 'tldraw'
import {
  demo_assets,
  demo_board_read,
  demo_folder,
  demo_format,
  demo_records_max,
} from './demo_board'

const picture = './pictures/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08.png'

function board(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const store: Record<string, unknown> = {
    'document:document': { id: 'document:document', typeName: 'document' },
    'page:page': { id: 'page:page', typeName: 'page' },
    'shape:a': { id: 'shape:a', typeName: 'shape', type: 'geo' },
    'asset:a': { id: 'asset:a', typeName: 'asset', props: { src: picture } },
    ...extra,
  }
  return { format: demo_format, snapshot: { store, schema: { schemaVersion: 2 } } }
}

test('a well-formed board is read whole', () => {
  const read = demo_board_read('alerts', board())
  expect(read?.name).toBe('alerts')
  expect(Object.keys(read?.snapshot.store ?? {})).toHaveLength(4)
})

test('a board of another format, or under a name that is no folder, is refused', () => {
  expect(demo_board_read('alerts', { ...board(), format: 'tldraw-sync.demo.0' })).toBeNull()
  expect(demo_board_read('../alerts', board())).toBeNull()
  expect(demo_board_read('Alerts', board())).toBeNull()
  expect(demo_board_read('', board())).toBeNull()
  expect(demo_board_read('alerts', null)).toBeNull()
  expect(demo_board_read('alerts', [board()])).toBeNull()
})

test('a record that is not of a drawing, or not under its own id, fails the whole board', () => {
  const user = { 'user:a': { id: 'user:a', typeName: 'user' } }
  const instance = { 'instance:a': { id: 'instance:a', typeName: 'instance' } }
  const moved = { 'shape:b': { id: 'shape:c', typeName: 'shape' } }
  const bare = { 'shape:b': 'shape' }
  for (const extra of [user, instance, moved, bare]) {
    expect(demo_board_read('alerts', board(extra))).toBeNull()
  }
})

test('a picture from anywhere but the board’s folder fails the whole board', () => {
  const sources = [
    'https://example.com/a.png',
    '/pictures/9f86d081884c7d65.png',
    './pictures/../board.json',
    './pictures/9f86d081884c7d65.svg',
    'data:image/png;base64,AAAA',
  ]
  for (const src of sources) {
    const asset = { 'asset:b': { id: 'asset:b', typeName: 'asset', props: { src } } }
    expect(demo_board_read('alerts', board(asset))).toBeNull()
  }
})

test('an empty board, or one past the bound on records, is refused', () => {
  const empty = { format: demo_format, snapshot: { store: {}, schema: {} } }
  expect(demo_board_read('alerts', empty)).toBeNull()
  const many: Record<string, unknown> = {}
  for (let n = 0; n < demo_records_max; n++) {
    many[`shape:${n}`] = { id: `shape:${n}`, typeName: 'shape' }
  }
  expect(demo_board_read('alerts', board(many))).toBeNull()
})

test('pictures are found in the board’s folder, and none can be added', async () => {
  const folder = demo_folder('alerts', 'https://example.com/site/demo.html?board=alerts')
  expect(folder.href).toBe('https://example.com/site/boards/alerts/')
  const assets = demo_assets(folder)
  const asset = (src: string) => ({ props: { src } }) as unknown as TLAsset
  const options = {} as never
  expect(assets.resolve?.(asset(picture), options)).toBe(new URL(picture, folder).href)
  expect(assets.resolve?.(asset('https://example.com/a.png'), options)).toBeNull()
  await expect(assets.upload(asset(picture), new File([], 'a.png'))).rejects.toThrow()
})

// What the drawer is told of a page: its shapes as lines it can place beside and change.

import { expect, test } from 'bun:test'
import type { SceneRecord } from './board_context'
import { page_shapes_text, shapes_told_max } from './drawer_page'

const rich = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const page: SceneRecord = { id: 'page:a', typeName: 'page', name: 'Plan' }
const card = (n: number, y: number, parentId = 'page:a'): SceneRecord => ({
  id: `shape:${n}`,
  typeName: 'shape',
  type: 'geo',
  parentId,
  x: 100,
  y,
  props: { w: 320, h: 120, geo: 'card', color: 'blue', fill: 'semi', richText: rich(`Card ${n}`) },
})

test('a page is told shape by shape, in reading order, with place, look, words and hash', () => {
  const note: SceneRecord = {
    id: 'shape:n',
    typeName: 'shape',
    type: 'text',
    parentId: 'page:a',
    x: 100,
    y: 20,
    props: { w: 200, color: 'grey', richText: rich('Owner') },
  }
  const records = [page, card(2, 400), card(1, 100), note, card(9, 0, 'page:b')]
  const text = page_shapes_text(records, { 'shape:1': 'abc', 'shape:n': 'def' }, 'page:a', 7)
  const lines = text.split('\n')
  expect(lines[0]).toContain('page:a now, read at base_sequence 7')
  expect(text).toContain('It reaches about\nx 420, y 520')
  expect(lines.slice(-3)).toEqual([
    'shape:n text at 100,20 w200 grey "Owner" #def',
    'shape:1 geo at 100,100 320x120 card blue semi "Card 1" #abc',
    'shape:2 geo at 100,400 320x120 card blue semi "Card 2"',
  ])
  expect(text).not.toContain('shape:9')
})

test('an empty page says so with its base, and a crowded one is cut at its limit', () => {
  expect(page_shapes_text([page], {}, 'page:a', 3)).toBe(
    'The page page:a is empty, read at base_sequence 3.',
  )
  const many = Array.from({ length: shapes_told_max + 5 }, (_, n) => card(n, n * 200))
  const text = page_shapes_text([page, ...many], {}, 'page:a', 1)
  expect(text.split('\n').filter((line) => line.startsWith('shape:'))).toHaveLength(shapes_told_max)
  expect(text.endsWith('… and 5 more: read the scene for those.')).toBe(true)
})

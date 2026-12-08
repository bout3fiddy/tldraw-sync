// A block on the board. Goal: what a shape's meta says is read within bounds or not at all,
// the lines taken from a file are exactly its words within both limits, and the shape made
// of them is plain text the board keeps as it keeps any other.

import { expect, test } from 'bun:test'
import { canvas_records_problem } from '../server/canvas_records'
import type { CanvasRecord } from './canvas_types'
import {
  block_gap_px,
  block_label_length_max,
  block_language,
  block_overhang,
  block_lines_max,
  block_place,
  block_read,
  block_shape,
  block_stored_bytes_max,
  block_text,
  block_title,
} from './board_block'
import { block_rows_max, block_rows_min } from './block_window'
import { scene_record_bytes_max } from './constants'

const block = { language: 'ts', label: 'src/shared/addressed.ts', first: 12, rows: null }

test('a shape carries a block in its meta, read whole and within bounds', () => {
  expect(block_read({ block })).toEqual(block)
  expect(block_read({ block: { ...block, language: null, extra: 1 } })).toEqual({
    ...block,
    language: null,
  })

  for (const meta of [
    null,
    'block',
    {},
    { block: null },
    { block: [] },
    { block: { ...block, language: 'cobol' } },
    { block: { ...block, language: undefined } },
    { block: { ...block, label: '' } },
    { block: { ...block, label: 'a\nb' } },
    { block: { ...block, label: 'x'.repeat(block_label_length_max + 1) } },
    { block: { ...block, first: 0 } },
    { block: { ...block, first: 1.5 } },
    { block: { ...block, first: '12' } },
    { block: { ...block, rows: block_rows_min - 1 } },
    { block: { ...block, rows: block_rows_max + 1 } },
    { block: { ...block, rows: 24.5 } },
    { block: { ...block, rows: '24' } },
    { block: { ...block, rows: 0 } },
  ]) {
    expect(block_read(meta)).toBeNull()
  }

  expect(block_read({ block: { ...block, label: 'x'.repeat(block_label_length_max) } })).not.toBe(
    null,
  )

  // A window is a whole count of lines within its bounds, and none is all the lines.
  const { rows: _, ...unwindowed } = block
  expect(block_read({ block: unwindowed })).toEqual(block)

  for (const rows of [block_rows_min, 24, block_rows_max]) {
    expect(block_read({ block: { ...block, rows } })).toEqual({ ...block, rows })
  }
})

test('a language is a known extension, and anything else is plain text', () => {
  expect(block_language('src/shared/addressed.ts')).toBe('ts')
  expect(block_language('a/b.test.TSX')).toBe('tsx')
  expect(block_language('tool.py')).toBe('py')
  expect(block_language('run.sh')).toBe('sh')
  expect(block_language('README.md')).toBeNull()
  expect(block_language('Makefile')).toBeNull()
  expect(block_language('.json')).toBeNull()
  expect(block_language('some.dir/notes')).toBeNull()
})

test('a range is the exact lines, tabs as two spaces and nothing trailing', () => {
  const text = 'one\n\ttwo  \r\n\nfour \t\nfive\n'
  expect(block_text(text, null, null)).toEqual({
    ok: true,
    lines: ['one', '  two', '', 'four', 'five'],
    first: 1,
  })
  expect(block_text(text, 2, 4)).toEqual({ ok: true, lines: ['  two', '', 'four'], first: 2 })
  expect(block_text(text, 5, 5)).toEqual({ ok: true, lines: ['five'], first: 5 })
  expect(block_text(text, 4, 900)).toEqual({ ok: true, lines: ['four', 'five'], first: 4 })
  expect(block_text('no newline', null, null)).toMatchObject({ lines: ['no newline'] })
})

test('a range is refused with the rule it broke', () => {
  const problem = (text: string, from: number | null, to: number | null) => {
    const taken = block_text(text, from, to)
    return taken.ok ? 'taken' : taken.problem
  }
  expect(problem('a\nb\n', 3, 4)).toContain('past its end')
  expect(problem('a\nb\n', 0, 1)).toContain('first line of 1')
  expect(problem('a\nb\n', 2, 1)).toContain('first line of 1')
  expect(problem(`a${String.fromCharCode(0)}b\n`, null, null)).toContain('NUL')
  expect(problem('\n\n  \n', null, null)).toContain('nothing to show')
  expect(problem('', null, null)).toContain('past its end')

  // Both sides of each limit.
  const many = (count: number) => 'x\n'.repeat(count)
  expect(problem(many(block_lines_max), null, null)).toBe('taken')
  expect(problem(many(block_lines_max + 1), null, null)).toContain(`${block_lines_max} lines`)
  expect(problem(many(block_lines_max + 1), 2, null)).toBe('taken')

  // One line of words, and the paragraph and document that hold it.
  const room = line_room()
  expect(problem('x'.repeat(room), null, null)).toBe('taken')
  expect(problem('x'.repeat(room + 1), null, null)).toContain('first line alone')
  expect(problem('é'.repeat(room / 2 + 1), null, null)).toContain('bytes')
  expect(problem('"'.repeat(room / 2 + 1), null, null)).toContain('bytes')

  // A file too long for one record is refused with the lines that do fit, and they do.
  const long = `${'const total = count + 1 // a line of code'.repeat(5)}\n`.repeat(block_lines_max)
  const told = problem(long, 101, null)
  const fit = Number(/Lines 101-(\d+) fit/.exec(told)?.[1])
  expect(fit).toBeGreaterThan(1000)
  expect(fit).toBeLessThan(block_lines_max)
  expect(problem(long, 101, fit)).toBe('taken')
  expect(problem(long, 101, fit + 1)).toContain(`Lines 101-${fit} fit`)
})

const place = { x: 0, y: 0, parent: 'page:page', index: 'a1' }

// How many bytes of words one line may hold: all a block stores, less what holds the line.
const line_room = () =>
  block_stored_bytes_max - JSON.stringify(block_shape(['x'], block, place).props.richText).length

test('every block that is taken fits one record, at the most lines and the most words', () => {
  const taken = (text: string) => {
    const read = block_text(text, null, null)
    const windowed = { ...block, label: 'x'.repeat(block_label_length_max), rows: block_rows_max }
    return read.ok ? JSON.stringify(block_shape(read.lines, windowed, place)).length : null
  }
  const short = taken('x\n'.repeat(block_lines_max))
  const wide = taken('x'.repeat(line_room()))
  expect(short).toBeGreaterThan(block_lines_max * 60)
  expect(short).toBeLessThan(scene_record_bytes_max - 1024)

  // The repository's own longest files are ordinary code, and fit whole.
  const line = '  const total = records.reduce((sum, record) => sum + record.bytes, 0)\n'
  const code = taken(line.repeat(1500))
  expect(code).toBeLessThan(scene_record_bytes_max - 1024)
  expect(wide).toBeGreaterThan(block_stored_bytes_max)
  expect(wide).toBeLessThan(scene_record_bytes_max - 1024)
})

test('a block is a plain text shape with one paragraph a line, and the board keeps it', () => {
  const lines = ['const a = 1', '', '  return a // done']
  const shape = block_shape(lines, block, { ...place, x: 40, y: 300, index: 'a2' })
  expect(shape).toMatchObject({
    type: 'text',
    x: 40,
    y: 300,
    parentId: 'page:page',
    index: 'a2',
    props: { font: 'mono', autoSize: true, textAlign: 'start' },
  })

  // A block with no window is kept as it always was, and one with a window says so.
  expect(shape.meta).toEqual({ block: { language: 'ts', label: block.label, first: 12 } })
  expect(block_read(shape.meta)).toEqual(block)
  const windowed = block_shape(lines, { ...block, rows: 24 }, place)
  expect(windowed.meta.block).toEqual({ language: 'ts', label: block.label, first: 12, rows: 24 })
  expect(windowed.props).toEqual(shape.props)

  const paragraphs = shape.props.richText.content as { type: string; content?: unknown[] }[]
  expect(paragraphs.map((p) => p.type)).toEqual(['paragraph', 'paragraph', 'paragraph'])
  expect(
    paragraphs.map((p) => (p.content ?? []).map((run) => (run as { text: string }).text).join('')),
  ).toEqual(lines)
  expect(JSON.stringify(shape.props.richText)).not.toContain('marks')

  const kept = { ...shape, id: 'shape:block' } as unknown as CanvasRecord
  expect(canvas_records_problem([kept])).toBeNull()
})

test('the head names the path and the lines', () => {
  expect(block_title(block, 29)).toBe('src/shared/addressed.ts · 12–40')
  expect(block_title(block, 1)).toBe('src/shared/addressed.ts · 12')
})

test('through a window the head counts the lines in view, of all there are', () => {
  const whole = { ...block, label: 'src/shared/addressed.test.ts', first: 1, rows: 18 }
  expect(block_title(whole, 35, 10)).toBe('src/shared/addressed.test.ts · 11–28 of 35')
  expect(block_title(whole, 35)).toBe('src/shared/addressed.test.ts · 1–18 of 35')
  expect(block_title(whole, 35, 17)).toBe('src/shared/addressed.test.ts · 18–35 of 35')

  // A range that is not from the file's first line says the range it is of.
  const ranged = { ...block, rows: 24 }
  expect(block_title(ranged, 60, 3)).toBe('src/shared/addressed.ts · 15–38 of 12–71')

  // Lines that fit their window are shown whole, and said as they always were.
  expect(block_title(ranged, 24)).toBe('src/shared/addressed.ts · 12–35')
  expect(block_title(whole, 18)).toBe('src/shared/addressed.test.ts · 1–18')
})

test('a new block goes under everything on the page, at its left edge and in front', () => {
  // Two digits of 18px type, the gutter and the margin, at the block's scale.
  const gutter = (2 * 18 * 0.6 + 22 + 20) * 0.75
  expect(block_overhang(40, 0, 18, 0.75).left).toBeCloseTo(gutter)
  expect(block_place([], 40)).toEqual({ x: gutter, y: 0, parent: 'page:page', index: 'a1' })

  const shape = (id: string, more: object) => ({
    id,
    typeName: 'shape',
    parentId: 'page:first',
    index: 'a1',
    x: 0,
    y: 0,
    props: {},
    ...more,
  })
  const points = [
    { x: 0, y: 0, z: 0.5 },
    { x: -30, y: 400, z: 0.5 },
  ]
  const records = [
    { id: 'page:first', typeName: 'page', index: 'a1' },
    shape('shape:box', { type: 'geo', x: 100, y: 50, index: 'a3', props: { w: 200, h: 100 } }),
    shape('shape:pen', {
      type: 'draw',
      x: 80,
      y: 10,
      index: 'a5',
      props: { scale: 1, segments: [{ type: 'free', points }] },
    }),
    shape('shape:group', { type: 'group', x: 500, y: 500, index: 'a4' }),
    shape('shape:child', {
      type: 'geo',
      parentId: 'shape:group',
      x: 10,
      y: 20,
      index: 'a9',
      props: { w: 5, h: 30 },
    }),
    shape('shape:elsewhere', { type: 'geo', parentId: 'page:other', y: 9000, index: 'aZ' }),
    shape('shape:words', {
      type: 'text',
      x: 60,
      y: 0,
      index: 'a2',
      props: {
        w: 100,
        size: 'm',
        scale: 2,
        richText: { type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph' }] },
      },
    }),
  ]
  expect(block_place(records, 40)).toEqual({
    x: 50 + gutter,
    y: 550 + block_gap_px,
    parent: 'page:first',
    index: 'a5V',
  })

  // On the page a request names, under what is there and nothing on the others.
  const other = { id: 'page:other', typeName: 'page', index: 'a2' }
  expect(block_place([...records, other], 40, 'page:other')).toEqual({
    x: gutter,
    y: 9000 + block_gap_px,
    parent: 'page:other',
    index: 'aZV',
  })
})

test('a new block goes under the window of a long one, not under all its lines', () => {
  const lines = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`)
  const page = { id: 'page:page', typeName: 'page', index: 'a1' }
  const under = (rows: number | null) => {
    const shape = block_shape(lines, { ...block, rows }, { ...place, y: 100 })
    return block_place([page, shape], 40).y - 100 - block_gap_px
  }
  const line_px = 18 * 1.35 * 0.75
  expect(under(null)).toBeCloseTo(60 * line_px)
  expect(under(24)).toBeCloseTo(24 * line_px)
  expect(under(60)).toBeCloseTo(60 * line_px)
})

test('the card reaches past the text by its head, gutter and margins, and holds its path', () => {
  expect(block_overhang(9, 600, 18, 1)).toEqual({
    left: 18 * 0.6 + 42,
    top: 46,
    right: 20,
    bottom: 18,
  })
  expect(block_overhang(1234, 600, 18, 0.5).left).toBeCloseTo((4 * 18 * 0.6 + 42) / 2)

  // Short lines: the card is still wide enough for its path.
  const narrow = block_overhang(9, 100, 18, 1)
  expect(narrow.left + 100 + narrow.right).toBeCloseTo(280)
})

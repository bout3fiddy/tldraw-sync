import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  brief_chars_max,
  brief_text,
  chat_lines,
  code_for_new,
  context_home,
  folder_ensure,
  folder_remove,
  note_read,
  note_write,
  pages_seen,
  rich_plain,
  tree_boards,
  type SceneRecord,
} from './board_context'

const temporary = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-context-')))

const rich = (...lines: string[]) => ({
  type: 'doc',
  content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
})

const page = (id: string, name: string): SceneRecord => ({ id, typeName: 'page', name })
const shape = (id: string, parentId: string, x: number, y: number, words: string) => ({
  id,
  typeName: 'shape',
  type: 'geo',
  parentId,
  x,
  y,
  props: { richText: rich(words) },
})

describe('the board folder', () => {
  test("the board's own data keeps its folders in ~/tldraw-sync, any other beside its data", () => {
    expect(context_home('/data/own', '/data/own', '/Users/p')).toBe('/Users/p/tldraw-sync')
    expect(context_home('/tmp/test-1', '/data/own', '/Users/p')).toBe('/tmp/test-1/home')
  })

  test('is made once, renamed with the board, and keeps its code link and notes', () => {
    const home = temporary()
    const code = temporary()
    const made = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics', code)
    expect(made.created).toBe(true)
    expect(path.basename(made.folder)).toBe('Mechanics (acc4ecca1f00000c)')
    expect(made.code).toBe(code)
    expect(fs.readFileSync(path.join(made.folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
    expect(fs.readFileSync(path.join(made.folder, 'AGENTS.md'), 'utf8')).toContain('# Mechanics')
    expect(fs.existsSync(path.join(home, 'parts', 'README.md'))).toBe(true)
    note_write(made.folder, 'Context: what joining costs', 'What joining a board costs.')
    fs.writeFileSync(path.join(made.folder, 'AGENTS.md'), 'Kept.\n')

    const renamed = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics / How', null)
    expect(renamed.created).toBe(false)
    expect(path.basename(renamed.folder)).toBe('Mechanics - How (acc4ecca1f00000c)')
    expect(fs.existsSync(made.folder)).toBe(false)
    expect(renamed.code).toBe(code)
    expect(fs.readFileSync(path.join(renamed.folder, 'AGENTS.md'), 'utf8')).toBe('Kept.\n')
    expect(note_read(renamed.folder, 'Context: what joining costs')).toBe(
      'What joining a board costs.',
    )
  })

  test('a new board works in the code of its tree, or in none when its tree has none', () => {
    const home = temporary()
    const code = temporary()
    const projects = [
      { id: 'top', boards: ['a000000000000001'] },
      { id: 'tech', parent: 'top', boards: ['a000000000000002', 'a000000000000003'] },
      { id: 'music', boards: ['b000000000000001', 'b000000000000002'] },
    ]
    expect(tree_boards(projects, 'a000000000000003').sort()).toEqual([
      'a000000000000001',
      'a000000000000002',
    ])
    expect(tree_boards(projects, 'c000000000000001')).toEqual([])
    folder_ensure(home, 'a000000000000001', 'Vision', code)
    folder_ensure(home, 'b000000000000001', 'Scales', null)
    const tech = tree_boards(projects, 'a000000000000003')
    const music = tree_boards(projects, 'b000000000000002')
    expect(code_for_new(home, tech, '/Users/p/app', '/Users/p')).toBe(code)
    expect(code_for_new(home, music, '/Users/p/app', '/Users/p')).toBeNull()
    expect(code_for_new(home, [], '/Users/p/app', '/Users/p')).toBe('/Users/p/app')
    expect(code_for_new(home, [], '/Users/p', '/Users/p')).toBeNull()
  })
})

test("a deleted board's folder goes, but not its code or the parts it saved", () => {
  const home = temporary()
  const code = temporary()
  fs.writeFileSync(path.join(code, 'main.ts'), 'kept')
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics', code)
  folder_ensure(home, 'aacb8acda6000014', 'Test Board', null)
  fs.mkdirSync(path.join(home, 'parts', 'staff'))
  note_write(folder, 'Plan', 'A note.')
  expect(folder_remove(home, 'acc4ecca1f00000c')).toBe(true)
  expect(fs.existsSync(folder)).toBe(false)
  expect(fs.readFileSync(path.join(code, 'main.ts'), 'utf8')).toBe('kept')
  expect(fs.existsSync(path.join(home, 'parts', 'staff'))).toBe(true)
  expect(fs.readdirSync(path.join(home, 'boards'))).toEqual(['Test Board (aacb8acda6000014)'])
  expect(folder_remove(home, 'acc4ecca1f00000c')).toBe(false)
  expect(() => folder_remove(home, '../boards')).toThrow()
})

describe('the brief', () => {
  test("names each page with its words in reading order, groups' children placed", () => {
    const records: SceneRecord[] = [
      page('page:a', 'Plan'),
      page('page:b', 'Empty'),
      shape('shape:2', 'page:a', 400, 0, 'right'),
      shape('shape:1', 'page:a', 0, 10, 'left'),
      { id: 'shape:g', typeName: 'shape', type: 'group', parentId: 'page:a', x: 0, y: 500 },
      shape('shape:3', 'shape:g', 0, 0, 'below'),
      { ...shape('shape:4', 'page:a', 0, -100, ''), props: { text: 'plain' } },
    ]
    const [plan, empty] = pages_seen(records)
    expect(plan!.words).toEqual(['plain', 'left', 'right', 'below'])
    expect(plan!.counts).toBe('5 shapes: 4 boxes, 1 groups')
    expect(empty!.counts).toBe('empty')
    const chat = chat_lines(
      [{ text: 'Pip, hello', reply: 'Hi.', claim: { label: 'Pip' }, created_at_ms: 1 }],
      [{ author: { label: 'Moss' }, text: 'Done.', created_at_ms: 3 }],
    )
    const text = brief_text({ board: 'Mechanics', records, agents: ['Pip'], chat }, new Date(0))
    expect(text).toContain('# Mechanics: the board now')
    expect(text).toContain('2 pages. Agents on it: Pip.')
    expect(text).toContain('## Page "Plan" (page:a)')
    expect(text).toMatch(/- Person: Pip, hello\n- Pip: Hi\.\n- Moss: Done\./u)
  })

  test('stays short on a board of any size', () => {
    const records: SceneRecord[] = []

    for (let p = 0; p < 40; p++) {
      records.push(page(`page:${p}`, `Page ${p}`))

      for (let s = 0; s < 200; s++) {
        records.push(shape(`shape:${p}-${s}`, `page:${p}`, s, s * 50, 'word '.repeat(60)))
      }
    }

    const text = brief_text({ board: 'Big', records, agents: [], chat: [] }, new Date(0))
    expect(text.length).toBeLessThanOrEqual(brief_chars_max + 20)
    expect(text).toContain('## Page "Page 39"')
  })

  test("reads tldraw's rich text as its paragraphs", () => {
    expect(rich_plain(rich('one', 'two'))).toBe('one / two')
    expect(rich_plain(undefined)).toBe('')
  })
})

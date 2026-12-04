// The rules of whiteboard-show, decided before the board is asked anything. Goal: a file is
// shown only when it is a regular file of text within bounds whose name is not a secret's,
// and a refusal says which rule.

import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { block_label_length_max } from '../shared/board_block'
import type { Options } from './commands'
import { help_commands, help_top } from './help'
import { directives } from './whiteboard_directives'
import { lines_range, secret_named, show_label, show_source } from './whiteboard_show'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'show-test-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const written = (name: string, content: string | Uint8Array) => {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}
const source = (file: string | null, flags: Partial<Options> = {}) =>
  show_source({ file, ...flags } as Options, root)

test('a range is from-to or one line, counted from 1', () => {
  expect(lines_range('12-40')).toEqual({ from: 12, to: 40 })
  expect(lines_range('7')).toEqual({ from: 7, to: 7 })
  expect(lines_range(' 3-3 ')).toEqual({ from: 3, to: 3 })

  for (const flag of ['', '0', '0-4', '5-4', '-4', '4-', 'a-b', '1-2-3', '1.5', '123456789']) {
    expect(lines_range(flag)).toBeNull()
  }
})

test('a secret is known by its name or its folder', () => {
  for (const file of [
    '.env',
    'app/.env.local',
    '/tmp/pih/board.binding',
    'server.KEY',
    'certs/site.pem',
    '/Users/a/.ssh/config',
    '/Users/a/.ssh/id_ed25519.pub',
    'backup/id_rsa',
    'id_rsa.old',
    '/Users/a/.aws/credentials',
    '.gnupg/pubring.kbx',
  ]) {
    expect(secret_named(file)).toBe(true)
  }

  for (const file of ['src/env.ts', 'keys.ts', 'binding.json', 'docs/ssh.md', 'pem.txt', 'a.env']) {
    expect(secret_named(file)).toBe(false)
  }
})

test('the head names a path from the working folder, and never one outside it', () => {
  expect(show_label('src/shared/addressed.ts', '/repo')).toBe('src/shared/addressed.ts')
  expect(show_label('/repo/src/a.ts', '/repo')).toBe('src/a.ts')
  expect(show_label('./a.ts', '/repo')).toBe('a.ts')
  expect(show_label('/Users/someone/notes/plan.txt', '/repo')).toBe('plan.txt')
  expect(show_label('../sibling/a.ts', '/repo')).toBe('a.ts')

  const long = show_label(`${'d/'.repeat(100)}a.ts`, '/repo')
  expect(long.length).toBe(block_label_length_max)
  expect(long.endsWith('/d/a.ts')).toBe(true)
})

test('a file range is taken with its language, label and first line', () => {
  const file = written('src/tool.ts', 'const a = 1\n\tconst b = 2 \nconst c = 3\n')
  expect(source(file, { lines: '2-3' })).toEqual({
    lines: ['  const b = 2', 'const c = 3'],
    block: { language: 'ts', label: 'src/tool.ts', first: 2 },
  })
  expect(source(file, { language: 'Python' })).toMatchObject({ block: { language: 'python' } })
  expect(source(written('notes.md', '# Notes\n'))).toMatchObject({
    lines: ['# Notes'],
    block: { language: null, label: 'notes.md', first: 1 },
  })
})

test('what may not be shown is refused with its rule, before anything is read', () => {
  const file = written('ok.ts', 'const a = 1\n')
  expect(source(null)).toContain('--file')
  expect(source(file, { lines: '4-2' })).toContain('--lines')
  expect(source(file, { lines: '9' })).toContain('past its end')
  expect(source(file, { language: 'cobol' })).toContain('--language is one of')
  expect(source(path.join(root, 'missing.ts'))).toContain('not a regular file')
  expect(source(root)).toContain('not a regular file')
  expect(source(written('.env.local', 'TOKEN=1\n'))).toContain('named as a secret')
  expect(source(written('.ssh/config', 'Host a\n'))).toContain('named as a secret')
  expect(source(written('nul.txt', new Uint8Array([97, 0, 98, 10])))).toContain('NUL')
  expect(source(written('latin.txt', new Uint8Array([0xe9, 0x0a])))).toContain('not UTF-8')
  expect(source(written('long.txt', 'x\n'.repeat(401)))).toContain('400 lines')
  expect(source(written('wide.txt', 'x'.repeat(16 * 1024 + 1)))).toContain('bytes')

  // A harmless name that leads to a secret is that secret.
  const link = path.join(root, 'settings.txt')
  fs.symlinkSync(path.join(root, '.env.local'), link)
  expect(source(link)).toContain('named as a secret')
})

test('agents are told the command: in the help, with an example, and in the directives', () => {
  const help = help_commands['whiteboard-show']
  expect(help).toContain('--file src/shared/addressed.ts')
  expect(help).toContain('--lines 12-40')
  expect(help).toContain('block_shown')
  expect(help).toContain('.env*')
  expect(help_top).toContain('whiteboard-show')

  const workflow = directives('/tmp/b').data as {
    argv: Record<string, string[]>
    capabilities: { argv: string }[]
  }
  expect(workflow.argv.show).toContain('whiteboard-show')
  expect(workflow.capabilities.some((capability) => capability.argv === 'show')).toBe(true)
})

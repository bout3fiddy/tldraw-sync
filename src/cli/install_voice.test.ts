// Where recordings become words is asked once, only where hearing here is slow; a service's key
// is kept only when the service takes it, and the file it goes in is the person's alone.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Terminal } from './install_terminal'
import { voice_answer, voice_ask, voice_text, voice_write, type KeyCheck } from './install_voice'

const key = 'sk-proj-abcdefghijklmnop_1234'

function typed(lines: (string | null)[]): Terminal & { shown: string; hiding: boolean[] } {
  const terminal = {
    shown: '',
    hiding: [] as boolean[],
    write: (text: string) => void (terminal.shown += text),
    line: () => (lines.length === 0 ? null : lines.shift()!),
    hidden: (on: boolean) => void terminal.hiding.push(on),
  }
  return terminal
}

const takes: KeyCheck = async (_, given) => given === key
const silent: KeyCheck = async () => null

test('a number, a name or Return chooses where to hear', () => {
  expect(voice_answer('')).toBe('here')
  expect(voice_answer('2')).toBe('openai')
  expect(voice_answer(' Groq ')).toBe('groq')
  expect(voice_answer('4')).toBeNull()
})

test('a service is kept with a key it takes, typed unseen', async () => {
  const terminal = typed(['2', key])
  expect(await voice_ask(terminal, takes)).toEqual({ hear: 'openai', key })
  expect(terminal.hiding).toEqual([true, false])
  expect(terminal.shown).not.toContain(key)
})

test('a refused key is asked again, and Return hears here instead', async () => {
  const terminal = typed(['3', 'gsk_refused_refused_refused', ''])
  expect(await voice_ask(terminal, takes)).toEqual({ hear: 'here' })
  expect(terminal.shown).toContain('Groq refused that key.')
})

test('a key the service could not be asked about is kept unchecked', async () => {
  const terminal = typed(['2', key])
  expect(await voice_ask(terminal, silent)).toEqual({ hear: 'openai', key })
  expect(terminal.shown).toContain('kept unchecked')
})

test('no answer hears here', async () => {
  expect(await voice_ask(typed([null]), takes)).toEqual({ hear: 'here' })
  expect(await voice_ask(typed(['9', '9', '9']), takes)).toEqual({ hear: 'here' })
})

test('voice.toml says where, and is readable only by its person', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'))
  try {
    const file = path.join(root, 'tldraw-sync', 'voice.toml')
    voice_write(file, { hear: 'groq', key })
    const text = fs.readFileSync(file, 'utf8')
    expect(text).toContain('hear = "groq"')
    expect(text).toContain(`key = "${key}"`)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(() => voice_write(file, { hear: 'here' })).toThrow()
    expect(voice_text({ hear: 'here' })).not.toContain('key =')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

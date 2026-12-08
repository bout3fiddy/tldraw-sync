// Part of `tldraw-sync install`: where recordings become words, written once to voice.toml for
// the ear (tools/hear.py) every agent on this computer shares. On Apple silicon or an NVIDIA GPU
// hearing here is quick, and nobody is asked. On a CPU alone it is a few seconds slower, so the
// person may choose a service instead, with their own key, which is checked before it is kept.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import type { Terminal } from './install_terminal'

export type Hear = 'here' | 'openai' | 'groq'
export type Voice = { readonly hear: 'here' } | { readonly hear: 'openai' | 'groq'; key: string }

// Where each service lists its models: a key it accepts there is a key it hears with.
export const service_models: Record<Exclude<Hear, 'here'>, string> = {
  openai: 'https://api.openai.com/v1/models',
  groq: 'https://api.groq.com/openai/v1/models',
}

const key_pattern = /^[A-Za-z0-9_.-]{16,512}$/

// Whether a key is one line plain enough to keep as it is.
export const key_plain = (key: string) => key_pattern.test(key)
const tries_max = 3
const check_ms = 10_000

export const voice_question = [
  'Voice: this computer hears speech on its processor, a few seconds behind.',
  '  1  Here: free, and the sound never leaves this computer (suggested)',
  '  2  OpenAI: quicker, with your OpenAI API key',
  '  3  Groq: quickest, with your Groq API key',
].join('\n')

export function voice_config_path(): string {
  const base = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  const file = path.join(base, 'tldraw-sync', 'voice.toml')
  assert(path.isAbsolute(file), 'the voice file has a definite place')
  return file
}

// Whether speech is heard quickly here: on Apple silicon's GPU, or an NVIDIA one.
export function voice_quick_here(): boolean {
  if (process.platform === 'darwin' && process.arch === 'arm64') return true

  return spawnSync('nvidia-smi', ['-L'], { stdio: 'ignore', timeout: 5000 }).status === 0
}

export function voice_answer(text: string): Hear | null {
  const answer = text.trim().toLowerCase()

  if (answer === '' || answer === '1' || answer === 'here') return 'here'
  if (answer === '2' || answer === 'openai') return 'openai'
  if (answer === '3' || answer === 'groq') return 'groq'
  return null
}

export function voice_text(voice: Voice): string {
  const lines = [
    '# How recordings become words, for every agent on this computer: "here", free, the sound',
    '# never leaving it; or "openai" or "groq", quicker, with your key. Read when the next',
    '# recording comes. See `tldraw-sync install --help`.',
    `hear = "${voice.hear}"`,
  ]

  if (voice.hear !== 'here') {
    assert(key_pattern.test(voice.key), 'a key is plain enough to write as it is')
    lines.push(`key = "${voice.key}"`)
  }

  return `${lines.join('\n')}\n`
}

export type KeyCheck = (hear: Exclude<Hear, 'here'>, key: string) => Promise<boolean | null>

// Whether the service takes the key: true or false, or null when it could not be asked.
export const key_check: KeyCheck = async (hear, key) => {
  try {
    const answer = await fetch(service_models[hear], {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(check_ms),
    })
    await answer.body?.cancel()
    if (answer.ok) return true
    return answer.status === 401 || answer.status === 403 ? false : null
  } catch {
    return null
  }
}

// Asks where to hear, and for a service its key, until the service takes one; without one,
// here.
export async function voice_ask(terminal: Terminal, check: KeyCheck): Promise<Voice> {
  terminal.write(`${voice_question}\n`)
  let hear: Hear | null = null

  for (let tries = 0; tries < tries_max && hear === null; tries++) {
    terminal.write('Choose 1, 2 or 3, or press Return for 1: ')
    const line = terminal.line()
    if (line === null) return { hear: 'here' }
    hear = voice_answer(line)
  }

  if (hear === null || hear === 'here') return { hear: 'here' }

  const named = hear === 'openai' ? 'OpenAI' : 'Groq'

  for (let tries = 0; tries < tries_max; tries++) {
    terminal.write(`Paste your ${named} API key (not shown), or press Return to hear here: `)
    terminal.hidden(true)
    const line = terminal.line()
    terminal.hidden(false)
    terminal.write('\n')
    const key = line?.trim() ?? ''

    if (key === '') return { hear: 'here' }

    if (!key_pattern.test(key)) {
      terminal.write('  That is not a key: one line of letters, digits, - and _.\n')
      continue
    }

    const taken = await check(hear, key)

    if (taken === false) {
      terminal.write(`  ${named} refused that key.\n`)
      continue
    }

    if (taken === null) terminal.write(`  ${named} did not answer; the key is kept unchecked.\n`)

    return { hear, key }
  }

  return { hear: 'here' }
}

// Writes voice.toml once, readable only by this person: it may hold a key.
export function voice_write(file: string, voice: Voice): void {
  assert(path.isAbsolute(file), 'the voice file has a definite place')
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, voice_text(voice), { mode: 0o600, flag: 'wx' })
}

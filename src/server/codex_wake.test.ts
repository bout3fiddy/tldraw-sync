import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexWakeTransport } from './codex_wake'

const id = '01234567-89ab-4def-89ab-0123456789ab'
const signal = new AbortController().signal
const source = new URL('../../tests/fixtures/codex-wake/client.mjs', import.meta.url)
let dir: string

class Fixture extends CodexWakeTransport {
  protected override isolated_client() {
    return join(dir, 'offline-client')
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codex-wake-'))
  const bytes = `#!${process.execPath}\n${readFileSync(source, 'utf8')}`
  writeFileSync(join(dir, 'offline-client'), bytes, { mode: 0o700 })
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('registration alone cannot launch installed Codex', async () => {
  const spawn = spyOn(Bun, 'spawn').mockImplementation(() => {
    throw Error('unexpected spawn')
  })

  try {
    const client = new CodexWakeTransport(id)
    expect(await client.send('hello', signal)).toEqual({ kind: 'not_started', reason: 'isolation' })
    expect(spawn).not.toHaveBeenCalled()
  } finally {
    spawn.mockRestore()
  }
})

test('reject names, switches, malformed UUIDs, oversized stdin and invalid deadlines', async () => {
  const invalid = { kind: 'not_started', reason: 'input' } as const

  for (const value of ['chat', '--last', '', `${id}\n`, id.replace('-4', '-0'), id.slice(1)]) {
    expect(await new Fixture(value).send('hello', signal)).toEqual(invalid)
  }

  const client = new Fixture(id)

  for (const prompt of ['', '  ', 'é'.repeat(8193), 'x'.repeat(16385)]) {
    expect(await client.send(prompt, signal)).toEqual(invalid)
  }

  for (const ms of [0, NaN, Infinity, 120001, 2.5]) {
    expect(await client.send('hello', signal, ms)).toEqual(invalid)
  }
})

test('CLI receives fixed argv, clean environment and literal UTF-8 on stdin only', async () => {
  const old = process.env.BOARD_WAKE_CANARY
  process.env.BOARD_WAKE_CANARY = 'fixture-only'

  try {
    const reply = 'λ\n$(false) --last --config=x "quotes"'
    const client = new Fixture(id.toUpperCase())
    expect(await client.send(reply, signal)).toEqual({ kind: 'completed', reply })
    const limit = '🟦'.repeat(4000)
    expect(await client.send(limit, signal)).toEqual({ kind: 'completed', reply: limit })
  } finally {
    if (old === undefined) delete process.env.BOARD_WAKE_CANARY
    else process.env.BOARD_WAKE_CANARY = old
  }
})

test('a pre-aborted signal and an OS exec refusal are definitely not dispatched', async () => {
  rmSync(join(dir, 'offline-client'))
  const client = new Fixture(id)
  expect(await client.send('x', AbortSignal.abort())).toEqual({
    kind: 'not_started',
    reason: 'cancelled',
  })
  expect(await client.send('x', signal)).toEqual({ kind: 'not_started', reason: 'spawn' })
})

test('reject malformed, oversized, partial or foreign terminal output', async () => {
  const client = new Fixture(id)

  for (const prompt of [
    'different thread',
    'too long',
    'blank',
    'not final',
    'tool',
    'truncated',
    'bad utf8',
  ]) {
    expect(await client.send(prompt, signal)).toEqual({ kind: 'uncertain', reason: 'output' })
  }

  expect(await client.send('failed', signal)).toEqual({ kind: 'uncertain', reason: 'exit' })
  expect((await client.send('oversize', signal)).kind).toBe('uncertain')
})

test('cancel after the exec witness, refuse concurrent dispatch, reap before return', async () => {
  const client = new Fixture(id)
  const cancel = new AbortController()
  const watcher = watch(dir)
  const ready = new Promise<number>((resolve) => {
    watcher.on('change', (_event, name) => {
      const match = /^(\d+)\.ready$/.exec(String(name))

      if (match) resolve(Number(match[1]))
    })
  })
  const pending = client.send('hold', cancel.signal, 1500)

  try {
    const pid = await Promise.race([ready, pending.then(() => 0)])
    expect(pid).toBeGreaterThan(1)
    expect(await client.send('x', signal)).toEqual({ kind: 'not_started', reason: 'busy' })
    cancel.abort('do not disclose this reason')
    expect(await pending).toEqual({ kind: 'uncertain', reason: 'cancelled' })
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
  } finally {
    watcher.close()
    cancel.abort()
    await pending
  }
})

test('group signal refusal returns uncertainty and quarantines the registration', async () => {
  const client = new Fixture(id)
  const kill = spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('fixture refusal'), { code: 'EPERM' })
  })

  try {
    expect(await client.send('hello', signal)).toEqual({ kind: 'uncertain', reason: 'cleanup' })
    expect(await client.send('again', signal)).toEqual({ kind: 'not_started', reason: 'cleanup' })
  } finally {
    kill.mockRestore()
  }
})

test('a deadline stops the child; an exited leader leaves no helper holding stdout', async () => {
  const client = new Fixture(id)
  expect(await client.send('hold', signal, 100)).toEqual({ kind: 'uncertain', reason: 'timeout' })
  expect(await client.send('helper', signal, 1500)).toEqual({ kind: 'completed', reply: 'helper' })
})

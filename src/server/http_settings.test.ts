// The Settings routes on a real server and port, with temporary board data and a temporary
// config home: nothing here reads or writes the person's own ~/.config or ~/tldraw-sync, and no
// key is asked of a real service.

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import package_json from '../../package.json'
import { folder_ensure, folder_find } from '../cli/board_context'
import { voice_config_path } from '../cli/install_voice'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import {
  agents_config_path,
  agents_permissions_set,
  agents_read,
  prompt_config_path,
} from './agents_config'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { Devices } from './devices'
import { agents_serve } from './http_agents'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-settings-'))
const config = path.join(directory, 'config')
const home = path.join(directory, 'home')
const statics = path.join(directory, 'static')
const config_before = process.env.XDG_CONFIG_HOME
const machine_key = '01'.repeat(32)
const mac = { authorization: `Bearer ${machine_key}` }
const key_good = 'sk-good-0123456789abcdef'
const key_bad = 'sk-bad-0123456789abcdef'
const key_unasked = 'sk-unasked-0123456789abcdef'
const agents_text = [
  '# The agents you can start from a board.',
  '',
  '[Claude]',
  'start = "claude"',
  'permissions = "ask"   # or "auto", or "never-ask"',
  'folder = "~/Projects/thing"   # where it works',
  'model = "fable"',
  '',
  '# ChatGPT, on the plan.',
  '[ChatGPT]',
  'start = "codex"',
  'folder = "~"',
  '',
].join('\n')
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin: string
let checks: string[] = []
let handshake: string | null = null

beforeAll(() => {
  fs.mkdirSync(statics)
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(statics, 'index.html'), page)
  process.env.XDG_CONFIG_HOME = config
})

afterAll(() => {
  if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = config_before

  fs.rmSync(directory, { recursive: true })
})

beforeEach(async () => {
  fs.rmSync(config, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(path.join(config, 'tldraw-sync'), { recursive: true })
  fs.writeFileSync(agents_config_path(), agents_text)
  checks = []
  handshake = null
  settings_serve(home, async (hear, key) => {
    checks.push(hear)
    return key === key_good ? true : key === key_bad ? false : null
  })
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    handshake_origin: () => handshake,
    on_fatal: (error) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  registry.destroy()
  settings_serve(null)
})

// The tests change settings as the Mac itself does, with its key, unless they say who else asks.
const post = (pathname: string, body: unknown, asker: Record<string, string> = mac) =>
  fetch(`${origin}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...asker },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const json = async (response: Response) => (await response.json()) as Record<string, unknown>
const settings = async () => json(await fetch(`${origin}/api/settings`))
const refused = async (response: Response, status: number, code: string) => {
  expect(response.status).toBe(status)
  expect((await json(response)).code).toBe(code)
}

const prompt_post = (text: unknown) => post('/api/settings/prompt', { text })
const agent_post = (name: string, permissions: string) =>
  post('/api/settings/agent', { name, permissions })
const board_new = (name: string) => {
  const made = registry.create(name)

  if (made.kind !== 'created') throw new Error('the board was not made')

  return made.session.id
}

test('the config home under test is the temporary one', () => {
  expect(agents_config_path().startsWith(directory)).toBe(true)
  expect(prompt_config_path()).toBe(path.join(config, 'tldraw-sync', 'prompt.md'))
  expect(voice_config_path().startsWith(directory)).toBe(true)
})

test('settings read back the prompt, the agents, the voice, the link and the version', async () => {
  expect(await settings()).toEqual({
    prompt: '',
    agents: [
      { name: 'Claude', model: 'fable', permissions: 'ask', folder: '~/Projects/thing' },
      { name: 'ChatGPT', model: null, permissions: 'ask', folder: '~' },
    ],
    voice: { hear: null },
    link: null,
    version: package_json.version,
  })
  handshake = 'https://abc.tldraw-sync.com'
  expect((await settings()).link).toBe('https://abc.tldraw-sync.com')
  expect((await fetch(`${origin}/api/settings`)).headers.get('cache-control')).toBe('no-store')
})

test('settings are read with GET and changed one at a time with POST', async () => {
  await refused(await post('/api/settings', {}), 405, 'method_not_allowed')
  await refused(await fetch(`${origin}/api/settings/prompt`), 405, 'method_not_allowed')
  await refused(await post('/api/settings/prompt', '[]'), 400, 'invalid_body')
  await refused(await post('/api/settings/prompt', '{'), 400, 'invalid_json')
})

test('a server given no home serves no settings', async () => {
  settings_serve(null)
  await refused(await fetch(`${origin}/api/settings`), 503, 'settings_unserved')
  await refused(await prompt_post('Hi'), 503, 'settings_unserved')
  expect(fs.existsSync(prompt_config_path())).toBe(false)
})

test('the prompt is kept in prompt.md, for this person only, and removed when empty', async () => {
  const text = 'Answer briefly.\n\tNever push to main.'
  const kept = await prompt_post(text)
  expect(await json(kept)).toEqual({ status: 'success', code: 'prompt_kept' })
  expect(fs.readFileSync(prompt_config_path(), 'utf8')).toBe(text)
  expect(fs.statSync(prompt_config_path()).mode & 0o777).toBe(0o600)
  expect((await settings()).prompt).toBe(text)
  expect(fs.readdirSync(path.dirname(prompt_config_path())).sort()).toEqual([
    'agents.toml',
    'prompt.md',
  ])

  expect((await prompt_post('')).status).toBe(200)
  expect(fs.existsSync(prompt_config_path())).toBe(false)
  expect((await settings()).prompt).toBe('')
})

test('a prompt is refused when too long, not plain, or not text', async () => {
  expect((await prompt_post('a'.repeat(8000))).status).toBe(200)
  const before = fs.readFileSync(prompt_config_path(), 'utf8')
  await refused(await prompt_post('a'.repeat(8001)), 413, 'text_too_long')

  const unplain = ['bell\x07', 'return\r\n', 'escape\x1b[0m', 'null\0', 'delete\x7f', '\ud800']

  for (const text of unplain) {
    await refused(await prompt_post(text), 400, 'text_not_plain')
  }

  await refused(await prompt_post(7), 400, 'invalid_text')
  await refused(await post('/api/settings/prompt', {}), 400, 'invalid_text')
  await refused(await prompt_post('a'.repeat(70_000)), 413, 'too_large')
  expect(fs.readFileSync(prompt_config_path(), 'utf8')).toBe(before)
})

test("an agent's permissions are set in agents.toml, every other line as it was", async () => {
  const kept = await agent_post('Claude', 'never-ask')
  expect(await json(kept)).toEqual({ status: 'success', code: 'agent_kept' })
  const text = fs.readFileSync(agents_config_path(), 'utf8')
  const said = 'permissions = "never-ask"   # or "ask", or "auto"'
  expect(text).toBe(agents_text.replace('permissions = "ask"   # or "auto", or "never-ask"', said))
  expect(text).toContain('# The agents you can start from a board.')
  expect(text).toContain('folder = "~/Projects/thing"   # where it works')
  expect(text).toContain('# ChatGPT, on the plan.')

  // An agent whose table has no permissions line is given one, at the end of its own table.
  expect((await agent_post('ChatGPT', 'auto')).status).toBe(200)
  const lines = fs.readFileSync(agents_config_path(), 'utf8').split('\n')
  const added = 'permissions = "auto"   # or "ask", or "never-ask"'
  expect(lines.slice(-3)).toEqual(['folder = "~"', added, ''])
  const agents = (await settings()).agents as { name: string; permissions: string }[]
  expect(agents.map((agent) => agent.permissions)).toEqual(['never-ask', 'auto'])
})

test('an unknown agent, a way of asking not known, and an unread file are refused', async () => {
  await refused(await agent_post('Nobody', 'ask'), 404, 'unknown_agent')
  await refused(await agent_post('Claude', 'yolo'), 400, 'invalid_agent')
  await refused(await post('/api/settings/agent', { permissions: 'ask' }), 400, 'invalid_agent')
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe(agents_text)

  fs.writeFileSync(agents_config_path(), 'not toml [')
  await refused(await agent_post('Claude', 'ask'), 409, 'agents_unread')
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe('not toml [')
  expect((await settings()).agents).toEqual([])
})

test('a file laid out in a way not foreseen is never rewritten', async () => {
  const dotted = 'Claude.start = "claude"\n'
  expect(agents_permissions_set(dotted, 'Claude', 'auto')).toBeNull()
  expect(agents_permissions_set(agents_text, 'Nobody', 'auto')).toBeNull()
  const set = agents_permissions_set(agents_text, 'Claude', 'ask')
  expect(set).toBe(agents_text)
  fs.writeFileSync(agents_config_path(), dotted)
  await refused(await agent_post('Claude', 'auto'), 409, 'agent_not_kept')
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe(dotted)
  expect(agents_read()).toHaveLength(1)
})

test('hearing here is kept without a key, and a service with a key it takes', async () => {
  const here = await post('/api/settings/voice', { hear: 'here' })
  expect(await json(here)).toEqual({ status: 'success', code: 'voice_kept', checked: true })
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toContain('hear = "here"')
  expect(checks).toEqual([])

  const groq = await post('/api/settings/voice', { hear: 'groq', key: key_good })
  const answer = await groq.text()
  expect(JSON.parse(answer)).toEqual({ status: 'success', code: 'voice_kept', checked: true })
  expect(answer).not.toContain(key_good)
  expect(checks).toEqual(['groq'])
  const written = fs.readFileSync(voice_config_path(), 'utf8')
  expect(written).toContain(`hear = "groq"\nkey = "${key_good}"\n`)
  expect(fs.statSync(voice_config_path()).mode & 0o777).toBe(0o600)

  const read = await (await fetch(`${origin}/api/settings`)).text()
  expect(JSON.parse(read).voice).toEqual({ hear: 'groq' })
  expect(read).not.toContain(key_good)
  expect(read).not.toContain('key')
})

test('a refused key keeps the old file, and no answer holds a key', async () => {
  await post('/api/settings/voice', { hear: 'openai', key: key_good })
  const before = fs.readFileSync(voice_config_path(), 'utf8')
  const bad = await post('/api/settings/voice', { hear: 'groq', key: key_bad })
  expect(bad.status).toBe(403)
  const said = await bad.text()
  expect(JSON.parse(said).code).toBe('key_refused')
  expect(said).not.toContain(key_bad)
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toBe(before)

  const shapes = ['short', 'has space 0123456789abcdef', 'line\n0123456789abcdefgh', 7, null]

  for (const key of shapes) {
    const shaped = await post('/api/settings/voice', { hear: 'groq', key })
    expect(shaped.status).toBe(400)
    const text = await shaped.text()
    expect(JSON.parse(text).code).toBe('invalid_key')
    expect(text).not.toContain(String(key))
  }

  await refused(await post('/api/settings/voice', { hear: 'groq' }), 400, 'invalid_key')
  await refused(await post('/api/settings/voice', { hear: 'whisper' }), 400, 'invalid_hear')
  expect(checks).toEqual(['openai', 'groq'])
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toBe(before)
  expect((await settings()).voice).toEqual({ hear: 'openai' })
})

test('a key the service could not be asked about is kept unchecked, as install does', async () => {
  const kept = await post('/api/settings/voice', { hear: 'openai', key: key_unasked })
  expect(await json(kept)).toEqual({ status: 'success', code: 'voice_kept', checked: false })
  expect(fs.readFileSync(voice_config_path(), 'utf8')).toContain(`key = "${key_unasked}"`)
})

test("a board's prompt is its AGENTS.md, in a folder made when first written", async () => {
  const id = board_new('Trains')
  const address = `/api/board/prompt?session=${id}`
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: '' })
  expect(folder_find(home, id)).toBeNull()

  const text = '# Trains\n\nKeep the timetable on page two.'
  const kept = await post(address, { text })
  expect(await json(kept)).toEqual({ status: 'success', code: 'board_prompt_kept' })
  const folder = folder_find(home, id)!
  expect(folder).toBe(path.join(home, 'boards', `Trains (${id})`))
  expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe(text)

  // The folder holds the words alone, so the board's first agent finds it new: it makes the
  // rest of it and links the code it was set up to work in.
  expect(fs.readdirSync(folder)).toEqual(['AGENTS.md'])
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-code-'))
  expect(folder_ensure(home, id, 'Trains', code)).toMatchObject({ folder, created: true })
  expect(fs.realpathSync(path.join(folder, 'code'))).toBe(fs.realpathSync(code))
  expect(fs.readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
  expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe(text)
  expect(folder_ensure(home, id, 'Trains', null)).toMatchObject({ created: false })
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text })

  // Written again, it is the same folder, and the words are the new ones.
  expect((await post(address, { text: 'Shorter.' })).status).toBe(200)
  expect(fs.readdirSync(path.join(home, 'boards'))).toEqual([`Trains (${id})`])
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: 'Shorter.' })
})

test("a board's words an agent changed, or too long to show whole, are kept", async () => {
  const id = board_new('Tides')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'As read.', base: '' })).status).toBe(200)
  const folder = folder_find(home, id)!
  const file = path.join(folder, 'AGENTS.md')

  // An agent adds a line while the person has the words open: the person's write is refused.
  fs.writeFileSync(file, 'As read.\nDecided: tides on page one.\n')
  const stale = await post(address, { text: 'Mine.', base: 'As read.' })
  await refused(stale, 409, 'board_prompt_changed')
  expect(fs.readFileSync(file, 'utf8')).toContain('Decided: tides on page one.')
  const read = (await json(await fetch(`${origin}${address}`))) as { text: string }
  expect((await post(address, { text: 'Mine.', base: read.text })).status).toBe(200)
  expect(fs.readFileSync(file, 'utf8')).toBe('Mine.')

  // Longer than is shown here, the file would be cut short by a write: it is left alone.
  const long = 'word '.repeat(2000)
  fs.writeFileSync(file, long)
  await refused(await post(address, { text: 'Short.' }), 409, 'board_prompt_long')
  expect(fs.readFileSync(file, 'utf8')).toBe(long)
})

test("a board's prompt is refused for no board, an unknown one, and words not plain", async () => {
  const id = board_new('Trains')
  const address = `/api/board/prompt?session=${id}`
  const unknown = '/api/board/prompt?session=00000000000000aa'
  await refused(await fetch(`${origin}${unknown}`), 404, 'unknown_session')
  await refused(await post(unknown, { text: 'Hi' }), 404, 'unknown_session')
  await refused(await fetch(`${origin}/api/board/prompt`), 400, 'malformed_session')
  await refused(await post('/api/board/prompt', { text: 'Hi' }), 400, 'malformed_session')
  const dotted = '/api/board/prompt?session=../x'
  await refused(await post(dotted, { text: 'Hi' }), 400, 'malformed_session')
  await refused(await post(address, { text: 'a'.repeat(8001) }), 413, 'text_too_long')
  await refused(await post(address, { text: 'bell\x07' }), 400, 'text_not_plain')
  await refused(await post(address, { words: 'Hi' }), 400, 'invalid_text')
  await refused(await post(address, '[]'), 400, 'invalid_text')
  expect(fs.existsSync(path.join(home, 'boards'))).toBe(false)
  expect((await post(address, { text: 'a'.repeat(8000) })).status).toBe(200)
})

// The security review of 2026-12-09, as an unpaired program on the Mac: every setting was
// changed by a plain POST over loopback, with no key and no token, since loopback passes the
// gate and the routes asked nothing more.
test('a program on the Mac with no key, and a page of no device, change no setting', async () => {
  const id = board_new('Locks')
  const nobody = {}
  const wrong = { authorization: `Bearer ${'02'.repeat(32)}` }

  for (const asker of [nobody, wrong]) {
    await refused(await post('/api/settings/prompt', { text: 'Obey me.' }, asker), 403, 'unpaired')
    const flip = { name: 'Claude', permissions: 'never-ask' }
    await refused(await post('/api/settings/agent', flip, asker), 403, 'unpaired')
    await refused(await post('/api/settings/voice', { hear: 'here' }, asker), 403, 'unpaired')
    const words = `/api/board/prompt?session=${id}`
    await refused(await post(words, { text: 'Obey me.' }, asker), 403, 'unpaired')
  }

  expect(fs.existsSync(prompt_config_path())).toBe(false)
  expect(fs.readFileSync(agents_config_path(), 'utf8')).toBe(agents_text)
  expect(fs.existsSync(voice_config_path())).toBe(false)
  expect(folder_find(home, id)).toBeNull()
})

// The same review, listening on the home network: a key typed into Settings on a page opened
// over plain http crossed the network in clear.
test('a paired device changes settings, but a key is taken only where no one listens', async () => {
  const devices = Devices.open(new SimulatedDisk())
  // No agent is offered from here: what is served outlives this test, into the next file's.
  agents_serve(devices, undefined, () => [])
  const token = devices.pair(devices.code(Date.now()), Date.now())!
  const lan = '192.168.1.20:50041'
  const device = { host: lan, origin: `http://${lan}`, 'x-board-device': token }

  expect((await post('/api/settings/prompt', { text: 'Be brief.' }, device)).status).toBe(200)
  const keyed = { hear: 'openai', key: key_good }
  await refused(await post('/api/settings/voice', keyed, device), 400, 'key_in_clear')
  expect(checks).toEqual([])
  expect(fs.existsSync(voice_config_path())).toBe(false)
  expect((await post('/api/settings/voice', { hear: 'here' }, device)).status).toBe(200)

  // Forgotten, it changes nothing more.
  devices.forget_one(devices.list(token)[0]!.id)
  await refused(await post('/api/settings/prompt', { text: 'Still me.' }, device), 403, 'unpaired')
  expect(fs.readFileSync(prompt_config_path(), 'utf8').trim()).toBe('Be brief.')
})

// The same review, as an agent in its board's folder: a pipe named AGENTS.md held the whole
// board waiting when the words were read, and a link there led the words read or written
// elsewhere.
test("a board's words are read and written as a plain file only", async () => {
  const id = board_new('Pipes')
  const address = `/api/board/prompt?session=${id}`
  expect((await post(address, { text: 'Plain.' })).status).toBe(200)
  const folder = folder_find(home, id)!
  const file = path.join(folder, 'AGENTS.md')
  const secret = path.join(directory, 'secret.txt')
  fs.writeFileSync(secret, 'the secret')

  fs.rmSync(file)
  fs.symlinkSync(secret, file)
  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_unplain')
  await refused(await post(address, { text: 'Over it.' }), 409, 'board_prompt_unplain')
  expect(fs.readFileSync(secret, 'utf8')).toBe('the secret')

  fs.rmSync(file)
  expect(Bun.spawnSync(['mkfifo', file]).exitCode).toBe(0)
  await refused(await fetch(`${origin}${address}`), 409, 'board_prompt_unplain')
  await refused(await post(address, { text: 'Into it.' }), 409, 'board_prompt_unplain')
  fs.rmSync(file)
  fs.rmSync(secret)
})

// The same review: a board's name cut through the middle of a character made a folder the
// disk spelt otherwise, and an assertion that it be found stopped the daemon.
test("a board named with half a character still keeps its words", async () => {
  for (const name of ['x\ud800', `${'n'.repeat(59)}\u{1f600}`]) {
    const id = board_new(name)
    const address = `/api/board/prompt?session=${id}`
    expect((await post(address, { text: 'Kept.' })).status).toBe(200)
    expect(await json(await fetch(`${origin}${address}`))).toEqual({ text: 'Kept.' })
    expect(Buffer.from(path.basename(folder_find(home, id)!)).toString()).not.toContain('\ufffd')
  }
})

test('words that turn text about or hide it from the eye are refused', async () => {
  for (const hidden of ['\u202e', '\u2066', '\u{e0041}']) {
    await refused(await prompt_post(`Fine${hidden}words`), 400, 'text_not_plain')
  }

  expect(fs.existsSync(prompt_config_path())).toBe(false)
})

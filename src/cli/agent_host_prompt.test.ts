// The person's own prompt (prompt.md) reaches every kind of agent: Claude Code as part of its
// system prompt, Codex in its instructions, and agy before its first message. The config home
// here is a temporary one.

import { afterAll, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  claude_argv,
  codex_thread,
  prompt_config_path,
  prompt_read,
  type AgentConfig,
} from '../server/agents_config'
import { desk_system, host_system } from './agent_host'
import { AgyBridge } from './agy_bridge'
import { drawer_system, entity_said } from './drawer_port'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-prompt-'))
const config_before = process.env.XDG_CONFIG_HOME
const words = 'Answer in one line.\nNever push to main.'
const introduced =
  "These are the person's own standing instructions for every agent on every board:\n" + words
const agent = (start: string): AgentConfig => ({
  name: 'Agent',
  start,
  permissions: 'ask',
  folder: directory,
})

beforeAll(() => {
  process.env.XDG_CONFIG_HOME = directory
})

afterAll(() => {
  if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = config_before

  fs.rmSync(directory, { recursive: true })
})

test('the prompt is read from prompt.md beside the agents file, and is none when empty', () => {
  const file = prompt_config_path()
  expect(file).toBe(path.join(directory, 'tldraw-sync', 'prompt.md'))
  expect(prompt_read()).toBeNull()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, ' \n')
  expect(prompt_read()).toBeNull()
  fs.writeFileSync(file, `${words}\n`)
  expect(prompt_read()).toBe(words)
  fs.writeFileSync(file, 'a'.repeat(9000))
  expect(prompt_read()).toHaveLength(8000)
  fs.writeFileSync(file, `${words}\n`)
})

test('what an agent is told holds the prompt as its own paragraph, and nothing when none', () => {
  const told = host_system('/tmp/binding.json', null, directory, prompt_read())
  expect(told.split('\n\n')).toContain(introduced.split('\n\n')[0]!)
  expect(told).toContain(`\n\n${introduced}\n\n`)
  expect(told.startsWith(`${entity_said(null)} You are the thinker`)).toBe(true)

  const plain = host_system('/tmp/binding.json', null, directory, null)
  expect(plain).not.toContain('standing instructions')
  expect(told.replace(`${introduced}\n\n`, '')).toBe(plain)
})

test('Claude Code, Codex and agy are each told the prompt', () => {
  const told = host_system('/tmp/binding.json', null, directory, prompt_read())

  const argv = claude_argv(agent('claude'), told)
  expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain(introduced)

  expect(codex_thread(agent('codex'), told, directory).instructions).toContain(introduced)

  const agy = new AgyBridge(told)
  const content = [{ type: 'text', text: 'Hello' }]
  const user = { type: 'user', uuid: 'u1', message: { role: 'user', content } }
  const first = agy.host(JSON.stringify(user)).agy.join('\n')
  expect(first).toContain(JSON.stringify(introduced).slice(1, -1))
  expect(first).toContain('Hello')

  // Said once: the next message is the person's words alone.
  agy.agy({ event: 'result', result: { status: 'SUCCESS' } })
  const second = agy.host(JSON.stringify({ ...user, uuid: 'u2' })).agy.join('\n')
  expect(second).toContain('Hello')
  expect(second).not.toContain('standing instructions')
})

test('the thinker and the drawer are each told they are one agent, speaking as I', () => {
  expect(entity_said('Moss')).toContain('part of Moss, an agent entity')
  expect(entity_said('Moss')).toContain('Speak as Moss, in the first person')
  const drawer = drawer_system('Moss', '/tmp/binding.json', null, '')
  expect(drawer.startsWith(entity_said('Moss'))).toBe(true)
})

test('an agent is told the page of each pack its board is given, after the prompt', () => {
  const pack = {
    name: 'design',
    about: 'Designs true to the app',
    version: '0.2.0',
    folder: '/tmp/home/packs/design',
    page: 'Look at the real screen first.\n\nDraw the phone beside the iPad.',
  }
  const parts = '/tmp/home/parts'
  const board = { folder: directory, code: null, parts, title: 'Board', packs: [pack] }
  const told = host_system('/tmp/binding.json', board, directory, prompt_read())
  const said = `The pack "design" 0.2.0, in /tmp/home/packs/design:\n${pack.page}`
  expect(told).toContain(`\n\n${said}\n\n`)
  expect(told.indexOf(said)).toBeGreaterThan(told.indexOf(introduced))
  expect(told).toContain('This board is given packs.')

  const none = host_system('/tmp/binding.json', { ...board, packs: [] }, directory, null)
  expect(none).not.toContain('pack')
})

test('the desk system prompt tells it how to fetch pictures and videos into its workbench', () => {
  const prompt = desk_system(
    'Alder',
    '/tmp/binding.json',
    '/tmp/board',
    '/tmp/board/desk',
    '/tmp/board/desk/Alder.record.md',
  )
  const crop_cmd =
    'tldraw-sync whiteboard-crop --binding /tmp/binding.json ' +
    '--event <event-id> --picture <picture-number> --out <new-png>'
  expect(prompt).toContain(crop_cmd)
  expect(prompt).not.toContain(`${crop_cmd} --json`)
  expect(prompt).toContain(
    'tldraw-sync whiteboard-video --binding /tmp/binding.json --event <event-id> --out <new-file>',
  )
  expect(prompt).toContain('/tmp/board/desk')
})

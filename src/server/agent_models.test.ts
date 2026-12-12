// The models an agent may work with, as its program lists them: which are offered, which is
// ticked, how the lists are kept fresh, and the two programs asked for real (a stand-in for
// each, speaking as Claude Code and Codex's app server do).
// Method: the parsers on answers shaped as the real programs gave them on 2026-12-09; the
// book on a clock of its own; the asking on stand-in programs in a temporary folder.

import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { thinkers_checked, thinker_about_max } from '../shared/agent_models'
import {
  ModelBook,
  claude_listed,
  codex_listed,
  fresh_ms,
  models_ask,
  retry_ms,
  settings_files,
  settings_stamp,
  thinkers_offered,
  type Listed,
} from './agent_models'
import type { AgentConfig } from './agents_config'

// Claude Code's answer to initialize, as it listed its models on 2026-12-09, in brief.
const claude_models = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
  {
    value: 'opus',
    resolvedModel: 'claude-opus-5-5',
    displayName: 'Opus 5.5',
    description: 'For complex work and everyday tasks',
  },
  {
    value: 'fable',
    resolvedModel: 'claude-fable-5-2',
    displayName: 'Fable 5.2',
    description: 'For your toughest challenges',
  },
  {
    value: 'sonnet',
    resolvedModel: 'claude-sonnet-5-5',
    displayName: 'Sonnet 5.5',
    description: 'Most efficient for simpler tasks',
  },
  {
    value: 'haiku',
    resolvedModel: 'claude-haiku-5-5',
    displayName: 'Haiku 5.5',
    description: 'Fastest for quick answers',
  },
  {
    value: 'claude-opus-4-8',
    resolvedModel: 'claude-opus-4-8',
    displayName: 'Opus 4.8',
    overflow: true,
  },
]

// Codex's model/list, as it answered on 2026-12-09, in brief.
const codex_list = {
  data: [
    {
      model: 'gpt-6.2-sol',
      displayName: 'GPT-6.2-Sol',
      description: 'Fast, go-to model for coding and everyday work.',
      hidden: false,
      isDefault: true,
    },
    {
      model: 'gpt-6.2-astra',
      displayName: 'GPT-6.2-Astra',
      description: 'Our most capable model for complex coding and professional work.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-6.1-terra',
      displayName: 'GPT-6.1 Terra',
      description: 'Efficient model that excels at visual understanding and computer use.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-6.1-sol',
      displayName: 'GPT-6.1-Sol',
      description: 'Previous generation model for coding and everyday work.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-6-luna',
      displayName: 'GPT-6-Luna',
      description: 'Fast and affordable model for easier tasks.',
      hidden: false,
      isDefault: false,
    },
    {
      model: 'gpt-reserve',
      displayName: 'GPT-Reserve',
      description: 'Fast and affordable agentic coding model.',
      hidden: true,
      isDefault: false,
    },
  ],
  nextCursor: null,
}

const ids = (listed: { models: readonly { id: string }[] }) => listed.models.map((one) => one.id)

test("Claude's few are those it offers, not its alias, its older ones or the desk's", () => {
  const listed = claude_listed(claude_models, 'haiku')!
  expect(listed.usual).toBe('opus')
  const offered = thinkers_offered(listed, undefined)
  expect(offered).toEqual({
    models: [
      { id: 'opus', name: 'Opus 5.5', about: 'For complex work and everyday tasks' },
      { id: 'fable', name: 'Fable 5.2', about: 'For your toughest challenges' },
      { id: 'sonnet', name: 'Sonnet 5.5', about: 'Most efficient for simpler tasks' },
    ],
    chosen: 'opus',
  })
  expect(thinkers_checked({ Claude: offered }, 8)).toEqual({ Claude: offered })

  // The agent's own model is ticked; an older one is shown after the few, by its own name, and
  // one its program does not list at all by the name it was given.
  expect(thinkers_offered(listed, 'fable').chosen).toBe('fable')
  const older = thinkers_offered(listed, 'claude-opus-4-8')
  expect(ids(older)).toEqual(['opus', 'fable', 'sonnet', 'claude-opus-4-8'])
  expect(older.models[3]).toEqual({ id: 'claude-opus-4-8', name: 'Opus 4.8', about: '' })
  const unknown = thinkers_offered(listed, 'mystery-1')
  expect(unknown.models[3]).toEqual({ id: 'mystery-1', name: 'mystery-1', about: '' })
  expect(thinkers_checked({ Claude: unknown }, 8)).not.toBeNull()

  // Without a desk, Haiku is offered as any other; nothing usable is nothing listed.
  expect(ids(thinkers_offered(claude_listed(claude_models, undefined)!, undefined))).toEqual([
    'opus',
    'fable',
    'sonnet',
  ])
  expect(claude_listed([{ value: 'default' }, { value: '-x' }], undefined)).toBeNull()
  expect(claude_listed('no', undefined)).toBeNull()
})

test("Codex's few are its first, the one its config names ticked, else its default", () => {
  const listed = codex_listed(codex_list, 'gpt-6.2-astra', 'gpt-6-luna')!
  const offered = thinkers_offered(listed, undefined)
  expect(ids(offered)).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra'])
  expect(offered.chosen).toBe('gpt-6.2-astra')
  expect(offered.models[1]!.about).toBe(
    'Our most capable model for complex coding and professional work.',
  )
  expect(codex_listed(codex_list, undefined, 'gpt-6-luna')!.usual).toBe('gpt-6.2-sol')
  expect(codex_listed(codex_list, 'gpt-gone', 'gpt-6-luna')!.usual).toBe('gpt-6.2-sol')

  // Hidden ones are offered only when they are the agent's own.
  expect(ids(thinkers_offered(listed, 'gpt-reserve'))).toContain('gpt-reserve')
  expect(codex_listed({ data: [] }, undefined, undefined)).toBeNull()
  expect(codex_listed(null, undefined, undefined)).toBeNull()
})

test('what a model is for is said briefly, and a page checks what it reads', () => {
  const long = 'word '.repeat(80)
  const listed = claude_listed(
    [{ value: 'fable', displayName: 'Fable', description: long }],
    undefined,
  )!
  const about = listed.models[0]!.about
  expect(about.length).toBe(thinker_about_max)
  expect(about.endsWith('…')).toBe(true)

  const one = { id: 'fable', name: 'Fable', about: '' }
  expect(thinkers_checked({ Claude: { models: [one], chosen: 'fable' } }, 8)).not.toBeNull()
  for (const bad of [
    { Claude: { models: [one], chosen: 'opus' } },
    { Claude: { models: [], chosen: 'fable' } },
    { Claude: { models: [one, one, one, one, one], chosen: 'fable' } },
    { Claude: { models: [{ ...one, id: '-x' }], chosen: '-x' } },
    { ' Claude ': { models: [one], chosen: 'fable' } },
    [],
    null,
  ]) {
    expect(thinkers_checked(bad, 8)).toBeNull()
  }
})

const claude: AgentConfig = { name: 'Claude', start: 'claude', permissions: 'ask', folder: '/tmp' }

test('the book asks a program once, again an hour on, and sooner when it did not say', async () => {
  let now_ms = 0
  const answers: (Listed | null)[] = []
  let asked = 0
  const book = new ModelBook(
    async () => {
      asked += 1
      return answers.shift() ?? null
    },
    () => now_ms,
    () => '',
  )
  const listed = claude_listed(claude_models, 'haiku')!

  // The first wanting waits for the program; then what it said is kept, and allows a start.
  answers.push(listed)
  expect((await book.offered(claude))?.chosen).toBe('opus')
  expect(await book.offered({ ...claude, model: 'fable' })).toMatchObject({ chosen: 'fable' })
  expect(asked).toBe(1)
  expect(book.allows(claude, 'sonnet')).toBe(true)
  expect(book.allows(claude, 'gpt-9')).toBe(false)
  expect(book.allows({ ...claude, model: 'gpt-9' }, 'gpt-9')).toBe(true)

  // An hour on it is asked again; while it says nothing new, what was kept stands.
  now_ms += fresh_ms
  expect(await book.offered(claude)).not.toBeNull()
  await Bun.sleep(0)
  expect(asked).toBe(2)
  now_ms += fresh_ms - 1
  await book.offered(claude)
  expect(asked).toBe(2)

  // A changed command is another program: asked at once. One that never says is asked again
  // a minute on, not at every look.
  const other = { ...claude, start: 'claude --other' }
  expect(await book.offered(other)).toBeNull()
  expect(asked).toBe(3)
  await book.offered(other)
  expect(asked).toBe(3)
  now_ms += retry_ms
  answers.push(listed)
  expect(await book.offered(other)).not.toBeNull()
  expect(asked).toBe(4)
})

test("the book asks at once when its program's settings change, as Codex's model did", async () => {
  let stamp = '1'
  let asked = 0
  const listed = claude_listed(claude_models, 'haiku')!
  const book = new ModelBook(
    async () => {
      asked += 1
      return listed
    },
    () => 0,
    () => stamp,
  )

  await book.offered(claude)
  await book.offered(claude)
  expect(asked).toBe(1)
  stamp = '2'
  expect(await book.offered(claude)).not.toBeNull()
  expect(asked).toBe(2)
})

test("a program's settings are stamped with when each last changed", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')))
  const was = process.env.CODEX_HOME
  process.env.CODEX_HOME = home

  try {
    const codex: AgentConfig = { ...claude, name: 'ChatGPT', start: 'codex', folder: home }
    expect(settings_files(codex)).toEqual([
      path.join(home, 'config.toml'),
      path.join(home, '.codex', 'config.toml'),
    ])
    expect(settings_stamp(codex)).toBe('0 0')
    fs.writeFileSync(path.join(home, 'config.toml'), 'model = "gpt-6.2-astra"\n')
    fs.utimesSync(path.join(home, 'config.toml'), 1000, 1000)
    const before = settings_stamp(codex)
    expect(before).toBe('1000000 0')
    fs.utimesSync(path.join(home, 'config.toml'), 2000, 2000)
    expect(settings_stamp(codex)).not.toBe(before)
    expect(settings_files({ ...claude, start: 'agy' })).toEqual([])
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = was
    fs.rmSync(home, { recursive: true, force: true })
  }
})

// Stand-ins for both programs, in a folder of their own: Claude Code's, which this repository
// keeps for its journeys, and an executable named codex that answers as its app server does.
const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-models-')))
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }))

test('Claude Code and Codex are asked for their models; a failing program gives none', async () => {
  const fake_claude = `${process.execPath} ${path.resolve('tests/fake_claude.ts')}`
  const asked = await models_ask({ ...claude, start: fake_claude, folder, desk: 'haiku' })
  expect(ids(asked!)).toEqual(['opus', 'fable', 'sonnet', 'haiku', 'fake-opus-1'])
  expect(ids(thinkers_offered(asked!, undefined))).toEqual(['opus', 'fable', 'sonnet'])

  const codex = path.join(folder, 'codex')
  const said = JSON.stringify(codex_list)
  fs.writeFileSync(
    codex,
    [
      `#!${process.execPath}`,
      "import { createInterface } from 'node:readline'",
      "if (process.argv[2] !== 'app-server') process.exit(2)",
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const { id, method, params } = JSON.parse(line)',
      `  if (method === 'model/list') console.log(JSON.stringify({ id, result: ${said} }))`,
      "  if (method === 'config/read' && params.cwd === process.cwd())",
      "    console.log(JSON.stringify({ id, result: { config: { model: 'gpt-6.2-astra' } } }))",
      '}',
    ].join('\n'),
    { mode: 0o755 },
  )
  const chatgpt = { name: 'ChatGPT', start: codex, permissions: 'ask' as const, folder }
  const listed = await models_ask({ ...chatgpt, desk: 'gpt-6-luna' })
  expect(listed?.usual).toBe('gpt-6.2-astra')
  expect(ids(thinkers_offered(listed!, undefined))).toEqual([
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-terra',
  ])

  expect(await models_ask({ ...claude, start: 'false', folder })).toBeNull()
  expect(await models_ask({ ...claude, start: path.join(folder, 'missing'), folder })).toBeNull()
})

import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { draw_url_tailnet, status, type Options } from '../src/cli/commands'
import { outcome_print, type Outcome, type OutputMode } from '../src/cli/output'
import { BoardRegistry } from '../src/server/board_registry'
import { server_start, static_files_load } from '../src/server/http'
import { pairing_create } from '../src/server/pairing'
import { disk_open, session_storage } from '../src/server/storage'
import { tailnet_discovery } from '../src/server/tailnet'
import { machine_key } from '../src/server/whiteboard_keys'
import { time_real } from '../src/shared/time'

const ip = '100.65.2.3'
const tailscale = (state: string) =>
  JSON.stringify({ BackendState: state, Self: { Online: true, TailscaleIPs: [ip] } })
const interfaces: typeof os.networkInterfaces = () => ({
  utun4: [
    {
      family: 'IPv4',
      address: ip,
      internal: false,
      cidr: `${ip}/32`,
      netmask: '255.255.255.255',
      mac: '00:00:00:00:00:00',
    },
  ],
})

// The production discovery and parser, fed a fixed `tailscale status` answer.
const active = () => tailnet_discovery(async () => tailscale('Running'), interfaces)
const inactive = () => tailnet_discovery(async () => tailscale('Stopped'), interfaces)

let root: string
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let data_directory_prior: string | undefined
let home: string
let other: string

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'status-tailnet-')))
  const disk = disk_open(root)
  registry = BoardRegistry.open({
    time: time_real,
    disk,
    ...session_storage(root),
    id_create: () => crypto.randomUUID().replaceAll('-', '').slice(0, 16),
  })
  const created = registry.create('Other')

  if (created.kind !== 'created') throw Error('board refused')

  other = created.session.id
  home = 'default'
  expect(registry.find(home)).not.toBeNull()
  const index = path.join(root, 'index.html')
  fs.writeFileSync(index, '<html></html>')
  server = await server_start({
    registry,
    machine_key: machine_key(disk),
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(root),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  fs.writeFileSync(
    path.join(root, 'server.json'),
    JSON.stringify({ pid: process.pid, port: server.port }),
  )
  data_directory_prior = process.env.BOARD_DATA_DIR
  process.env.BOARD_DATA_DIR = root
})

afterEach(() => {
  if (data_directory_prior === undefined) delete process.env.BOARD_DATA_DIR
  else process.env.BOARD_DATA_DIR = data_directory_prior

  void server.stop(true)
  registry.close()
  fs.rmSync(root, { recursive: true, force: true })
})

function options(session: string | null): Options {
  return { port: null, no_open: true, out: null, file: null, session, name: null, terminal: false }
}

function printed(outcome: Outcome, mode: OutputMode): string {
  let text = ''
  const write = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    text += String(chunk)
    return true
  })

  try {
    expect(outcome_print(outcome, mode)).toBe(0)
  } finally {
    write.mockRestore()
  }

  return text
}

test('status lists the selected board on the tailnet beside its local draw page', async () => {
  for (const [session, page] of [
    [null, '/s/default/draw'],
    [other, `/s/${other}/draw`],
  ] as const) {
    const outcome = await status(options(session), active())
    expect(outcome.kind).toBe('success')

    const json = JSON.parse(printed(outcome, 'json'))
    const local = new URL(json.draw_url)
    const tailnet = new URL(json.tailnet_draw_url)
    expect(json.session).toBe(session ?? home)
    expect(local.pathname).toBe(page)
    expect(tailnet.href).toBe(`http://${ip}:5173${page}`)
    expect(tailnet.port).toBe(local.port)
    expect(tailnet.hash + tailnet.search).toBe('')
    expect(JSON.stringify(json)).not.toMatch(/enroll|token|credential/)

    const human = printed(outcome, 'human').split('\n')
    const draw = human.findIndex((line) => line.startsWith('  Draw      '))
    expect(human[draw]).toContain(json.draw_url)
    expect(human[draw + 1]).toBe(`  Tailnet   ${json.tailnet_draw_url}`)
    expect(printed(outcome, 'quiet')).toBe(`${json.draw_url}\n`)
  }
})

test('status keeps the local draw page alone when Tailscale is not active', async () => {
  const outcome = await status(options(other), inactive())
  const json = JSON.parse(printed(outcome, 'json'))
  expect(json).toMatchObject({ session: other, tailnet_draw_url: null })
  expect(json.draw_url).toBe(`http://test.local:5173/s/${other}/draw`)

  const human = printed(outcome, 'human')
  expect(human).toContain(`  Draw      ${json.draw_url}`)
  expect(human).not.toContain('Tailnet')
})

test('a tailnet draw URL keeps scheme, port and path and never gains a fragment', () => {
  expect(draw_url_tailnet('http://mac.local:5173/draw', null)).toBeNull()
  expect(draw_url_tailnet('http://mac.local:5173/s/0123456789abcdef/draw', ip)).toBe(
    `http://${ip}:5173/s/0123456789abcdef/draw`,
  )
  expect(draw_url_tailnet(`http://${ip}:4000/draw`, ip)).toBe(`http://${ip}:4000/draw`)
  expect(() => draw_url_tailnet('http://mac.local:5173/draw#enroll=x', ip)).toThrow()
  expect(() => draw_url_tailnet('http://mac.local:5173/draw', 'mac.local')).toThrow()
})

test('the status command always reports tailnet_draw_url in JSON', async () => {
  const child = Bun.spawn([process.execPath, 'src/cli/main.ts', 'status', '--json'], {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const text = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)

  const json = JSON.parse(text)
  expect(json).toHaveProperty('tailnet_draw_url')
  expect(json.session).toBe(home)

  // The host's real Tailscale state decides the value; its shape is fixed either way.
  if (json.tailnet_draw_url !== null) {
    const tailnet = new URL(json.tailnet_draw_url)
    expect(tailnet.pathname).toBe('/s/default/draw')
    expect(tailnet.port).toBe('5173')
  }
})

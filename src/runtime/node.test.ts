// The board as a release runs it: the one built file (`bun run build:cli`) serves on Node, a pen
// draws and a stage sees it live through Node's server, and the same file on Bun opens what Node
// saved. The rest of the tests run on Bun alone; this is where the two must agree.

import { afterAll, beforeAll, expect, test } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTLSchema } from '@tldraw/tlschema'
import { client_connect, test_pen_draw } from '../simulation/test_pen'
import { wire_frames } from '../server/socket_wire'
import { port_any, repo_root } from '../cli/board_process'
import { test_pair } from '../server/own_https_fixture'
import { sleep, which } from './runtime'

const node = which('node')
const node_major = node === null ? 0 : node_version(node)
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'board-node-'))
const data = path.join(work, 'data')
const running: ChildProcess[] = []

beforeAll(async () => {
  if (node_major < 22) return

  // Build the exact release command in isolation. Old hosts respawn the old entry point
  // when handing their board to a newer version.
  fs.copyFileSync(path.join(repo_root, 'package.json'), path.join(work, 'package.json'))
  fs.symlinkSync(path.join(repo_root, 'src'), path.join(work, 'src'), 'dir')
  const built = Bun.spawnSync([process.execPath, 'run', 'build:cli'], { cwd: work })
  expect(built.exitCode, built.stderr.toString()).toBe(0)
  expect(fs.realpathSync(path.join(work, 'lib', 'tldraw-sync.mjs'))).toBe(
    fs.realpathSync(path.join(work, 'lib', 'yink.mjs')),
  )
  // Marked as Bun's own, the file is read by Bun as Latin-1: its ✓ came out as â.
  const head = fs.readFileSync(path.join(work, 'lib', 'yink.mjs'), 'utf8').slice(0, 200)
  expect(head).not.toContain('@bun')
  fs.mkdirSync(path.join(work, 'dist'))
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(work, 'dist', 'index.html'), page)
}, 60_000)

afterAll(() => {
  for (const child of running) child.kill('SIGKILL')
  fs.rmSync(work, { recursive: true, force: true })
})

const on_node_22 = test.skipIf(node_major < 22)

on_node_22('Node serves the board live, and Bun opens what it saved', async () => {
  const port = await port_any()
  const built = path.join(work, 'lib', 'yink.mjs')
  const on_node = await within('Node starting', board_start([node!, built], port), 30_000)

  // Deflate is agreed, as Bun agrees it: a large opening goes compressed.
  const connect = JSON.stringify({
    type: 'connect',
    connectRequestId: 'node',
    lastServerClock: 0,
    protocolVersion: 8,
    schema: createTLSchema().serialize(),
  })
  const sync = '/sync?role=stage&sessionId=wire&session=default'
  const opened = await within('the first frames', wire_frames(port, sync, connect, 1))
  expect(opened.agreed).toBe(true)

  const stage = await within('a stage on Node', client_connect(port, 'stage', 'default'))
  const drawn = () => stage.store.has('shape:onnode' as never)
  await within('a pen on Node', test_pen_draw(port, 'shape:onnode', drawn))
  stage.close()
  await within('Node stopping', board_stop(on_node))

  const alias = path.join(work, 'lib', 'tldraw-sync.mjs')
  const bun_started = board_start([process.execPath, alias], port)
  const on_bun = await within('Bun starting', bun_started, 30_000)
  const again = await within('a stage on Bun', client_connect(port, 'stage', 'default'))
  expect(again.store.has('shape:onnode' as never)).toBe(true)
  again.close()
  await within('Bun stopping', board_stop(on_bun))
}, 60_000)

// Each found by reviewers playing a stranger on the network, each failing here first: a reset
// after a refused upgrade ended the process, as did an upgrade with a body; and stalled
// connections, on https one still in its handshake, were held forever.
on_node_22('Node’s server outlasts a stranger’s resets, stalls and oversized bodies', async () => {
  const built = await Bun.build({
    entrypoints: [path.join(repo_root, 'tests', 'fixtures', 'serve_node_probe.ts')],
    target: 'node',
    format: 'esm',
    outdir: path.join(work, 'probe'),
    naming: 'probe.mjs',
  })
  expect(built.success).toBe(true)
  const tls = JSON.stringify(test_pair('probe.test'))
  const probe = Bun.spawnSync([node!, path.join(work, 'probe', 'probe.mjs')], {
    env: {
      ...process.env,
      PROBE_TLS: tls,
      NODE_TLS_REJECT_UNAUTHORIZED: '0',
      NODE_NO_WARNINGS: '1',
    },
    timeout: 30_000,
  })
  expect(probe.stderr.toString()).toBe('')
  expect(probe.exitCode).toBe(0)
  const found = JSON.parse(probe.stdout.toString())
  expect(found).toMatchObject({
    alive: 403,
    refused: { status: 'HTTP/1.1 403 Forbidden', closed: true },
    other: 'HTTP/1.1 400 Bad Request',
    big: { status: 'HTTP/1.1 403 Forbidden', empty: true },
    chunked: 'HTTP/1.1 413 Payload Too Large',
    stalled_closed: true,
  })
  expect(found.stop_ms).toBeLessThan(1000)
  expect(found.secure.silent_closed).toBe(true)
  expect(found.secure.stop_ms).toBeLessThan(1000)
  expect(found.port_after_stop).toBeGreaterThan(0)
}, 60_000)

// Each step bounded, so that one which never ends says which it was.
function within<T>(step: string, promise: Promise<T>, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${step} took over ${ms} ms`)), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

async function board_start(command: string[], port: number): Promise<ChildProcess> {
  const child = spawn(command[0]!, [...command.slice(1), 'serve', '--port', String(port)], {
    env: { ...process.env, BOARD_DATA_DIR: data },
    cwd: work,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  running.push(child)

  for (let tries = 0; tries < 100; tries++) {
    const status = await fetch(`http://127.0.0.1:${port}/api/status?server=1`).catch(() => null)
    if (status?.ok) return child
    await sleep(100)
  }
  throw new Error(`${command[0]} did not serve the board`)
}

async function board_stop(child: ChildProcess): Promise<void> {
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGTERM')
  await exited
}

function node_version(program: string): number {
  const result = Bun.spawnSync([program, '--version'])
  return Number(/^v(\d+)\./.exec(result.stdout.toString())?.[1] ?? 0)
}

// A release meets its devices itself (server/direct.ts), with a library that reaches for the
// runtime's own sockets and ciphers: built into one file, it must still open a channel and
// carry a request, on Node as on Bun.
on_node_22('one built file meets a device and carries a request, on Node and on Bun', async () => {
  const built = await Bun.build({
    entrypoints: [path.join(repo_root, 'src', 'runtime', 'direct_meet_fixture.ts')],
    target: 'node',
    format: 'esm',
    outdir: path.join(work, 'meet'),
    naming: 'meet.mjs',
  })
  expect(built.success).toBe(true)
  const file = path.join(work, 'meet', 'meet.mjs')
  const origin = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'

  for (const runtime of [node!, process.execPath]) {
    const ran = Bun.spawnSync([runtime, file], { cwd: work, stdout: 'pipe', stderr: 'pipe' })
    const said = ran.stdout.toString().trim()
    expect(`${ran.exitCode} ${ran.stderr.toString()}`).toStartWith('0 ')
    // The request arrived at the board as from a page of the handshake server, and its answer came
    // back.
    expect(said).toBe(`met 200 GET /api/thing?x=1 ${origin}`)
  }
}, 60_000)

// Exercise the deployed process interface against private temporary storage and a harmless opener.
import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { whiteboard_protocol } from '../shared/whiteboard'
import { test_pen_draw, test_stage_open } from '../simulation/test_pen'
import { stage_lent_url } from '../shared/board_render'
import { png_blank } from '../shared/png'
import { port_answers, port_any, port_free, port_hold } from './board_process'
import { port_pick } from './commands'
import { folder_ensure } from './board_context'

const entry = path.join(import.meta.dir, 'main.ts')
const directories: string[] = []
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7])
const protocol = String(whiteboard_protocol)
type Json = Record<string, any>

async function cli(directory: string, ...args: string[]) {
  return cli_from(process.cwd(), directory, ...args)
}

// The command run from a folder, as an agent runs it, with paths given from there.
async function cli_from(cwd: string, directory: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, entry, ...args], {
    cwd,
    env: {
      ...process.env,
      BOARD_DATA_DIR: directory,
      TMPDIR: directory,
      PATH: `${directory}:${process.env.PATH}`,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const stdout = await new Response(child.stdout).text()
  const exit_code = await child.exited
  const json = args.includes('--json') ? (JSON.parse(stdout) as Json) : {}
  return { exit_code, json, stdout }
}

function directory_create() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-cli-')))
  directories.push(directory)

  for (const opener of ['open', 'xdg-open']) {
    fs.writeFileSync(path.join(directory, opener), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  }

  return directory
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await cli(directory, 'stop', '--json')
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('help describes native operations; retired commands and unsupported flags fail', async () => {
  const dir = directory_create()
  const top = (await cli(dir, '--help')).stdout
  expect(top).toContain('Usage: yink <command>')
  expect(top).toContain('yink fetch --json')
  const install = (await cli(dir, 'install', '--help')).stdout
  expect(install).toContain('YINK_VOICE_KEY')
  expect(install).toContain('~/.config/tldraw-sync/agents.toml')
  expect(install).toContain('under tldraw-sync.com')
  expect((await cli(dir, 'update', '--help')).stdout).toContain('https://yink.app/install')
  expect(top).toContain('next_action')
  expect((await cli(dir, 'help', 'start')).stdout).toContain('--port <n>')
  expect((await cli(dir, 'whiteboard-edit', '--help')).stdout).toContain('base_hash')
  expect((await cli(dir, 'whiteboard-link', '--help')).stdout).toContain(`--protocol ${protocol}`)

  for (const name of [
    'whiteboard-publish',
    'whiteboard-preview',
    'whiteboard-snapshot',
    'cleanup-restore',
    'cleanup-snapshot',
    'cleanup-compose',
    'cleanup-publish',
  ]) {
    expect(top).not.toContain(name)
    const rejected = await cli(dir, name, '--json')
    expect(rejected.exit_code).toBe(1)
    expect(rejected.json).toMatchObject({
      code: 'usage_error',
      next_action: { action: 'fix_usage' },
    })
  }

  for (const args of [
    ['start', '--port', 'abc'],
    ['fetch', '--colour'],
    ['fetch', '--session', '../x'],
  ]) {
    expect((await cli(dir, ...args, '--json')).json.code).toBe('usage_error')
  }
})

async function daemon() {
  const dir = directory_create()
  const port = await port_any()
  const run = async (...args: string[]) => (await cli(dir, ...args, '--json')).json
  expect((await run('status')).exit_code).toBe(2)
  const start = () => run('start', '--no-open', '--port', String(port))
  const started = await start()
  expect(started).toMatchObject({ code: 'started', port, stage_opened: false })
  expect(started.draw_url).toEndWith(`:${port}/draw`)
  return { dir, port, run, start, started, origin: `http://127.0.0.1:${port}` }
}

async function draw(board: Awaited<ReturnType<typeof daemon>>, session: string) {
  const status = () => board.run('status', '--session', session)
  await test_pen_draw(
    board.port,
    `shape:pen-${session}`,
    async () => (await status()).shapes_count === 1,
    session,
  )
  expect((await board.run('fetch', '--session', session, '--no-open')).code).toBe('stage_closed')
  const { document_hash } = await status()
  const url = `${board.origin}/api/drawing.png?document_hash=${document_hash}&session=${session}`
  expect((await fetch(url, { method: 'PUT', body: png })).status).toBe(204)
  return document_hash
}

test('start, fetch and stop are idempotent and ink and PNG survive restart', async () => {
  const board = await daemon()
  const { dir, run, start, started } = board
  expect(await start()).toMatchObject({ code: 'already_running', pid: started.pid })
  expect(await run('fetch', '--no-open')).toMatchObject({ exit_code: 3, code: 'board_empty' })
  const document_hash = await draw(board, 'default')
  const out = path.join(dir, 'out', 'drawing.png')
  expect(await run('fetch', '--no-open', '--out', out)).toMatchObject({ path: out, document_hash })
  expect(fs.readFileSync(out)).toEqual(Buffer.from(png))
  expect((await cli(dir, 'fetch', '--no-open', '--quiet', '--out', out)).stdout).toBe(`${out}\n`)
  expect((await run('stop')).code).toBe('stopped')
  expect(fs.existsSync(path.join(dir, 'server.json'))).toBe(false)
  expect((await run('stop')).code).toBe('already_stopped')
  await start()
  expect(await run('fetch', '--no-open')).toMatchObject({ code: 'image_saved', document_hash })
}, 30_000)

test('a stale process file permits startup and a busy port is never selected', async () => {
  const dir = directory_create()
  const port = await port_any()
  fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ pid: 999_999, port }))
  expect((await cli(dir, 'status', '--json')).exit_code).toBe(2)
  expect((await cli(dir, 'start', '--no-open', '--json', '--port', String(port))).json.code).toBe(
    'started',
  )
  expect(await port_free(port)).toBe(false)
  const picked = await port_pick(port)
  expect(typeof picked === 'number' ? picked : picked.code).toBe('port_busy')
  expect(await port_pick(null)).toBeGreaterThan(0)
  await cli(dir, 'stop', '--json')
  expect(await port_free(port)).toBe(true)
}, 30_000)

// A page left open keeps trying its board's port while the board restarts. One that connected
// in the moment the port was tried, and waited, held that check open for good: `serve` never
// started, on GitHub's Mac once in sixty starts.
test('a port is found free while a caller keeps trying it', async () => {
  const port = await port_any()
  const held: net.Socket[] = []
  let trying = true
  const knock = () => {
    if (!trying) return
    const caller = net.connect({ host: '127.0.0.1', port })
    caller.once('connect', () => held.push(caller))
    caller.once('close', () => setImmediate(knock))
    caller.once('error', () => {})
  }
  for (let callers = 0; callers < 4; callers++) knock()

  try {
    for (let checks = 0; checks < 20; checks++) expect(await port_free(port)).toBe(true)
  } finally {
    trying = false
    for (const caller of held) caller.destroy()
  }
})

// Linux now and then gives a connection the port it is going to as the port it leaves from: with
// nothing listening, it meets itself. The port check took that for a program: on GitHub's Linux
// `serve` gave up on a free port and a journey's board did not start. Unheld, a free port among
// those the system gives out answers its own caller once in some fourteen thousand tries; held, as
// the check holds it, never. macOS refuses such a connection, so only Linux can show it.
test.skipIf(process.platform !== 'linux')(
  'a held port never answers the check with the check\'s own connection',
  async () => {
    const range = fs.readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8')
    const [first, last] = range.trim().split(/\s+/).map(Number) as [number, number]
    const even_first = first + (first % 2)
    let port = 0
    // An even port: the system gives those to connections first.
    do port = even_first + 2 * Math.floor(Math.random() * ((last - even_first) / 2))
    while (!(await port_free(port)))
    const release = await port_hold(port)
    let answers_count = 0

    try {
      for (let tries = 0; tries < 100_000; tries++) {
        if (await port_answers('127.0.0.1', port)) answers_count += 1
      }
    } finally {
      await release()
    }

    expect(answers_count).toBe(0)
    expect(await port_free(port)).toBe(true)
  },
  120_000,
)

test('a port chosen for the board is a valid free port', async () => {
  for (let tries = 0; tries < 200; tries++) {
    const port = await port_any()
    expect(port).toBeGreaterThanOrEqual(49152)
    expect(port).toBeLessThan(65536)
  }
})

test('capture follows home, but explicit retired targets never do', async () => {
  const board = await daemon()
  const { dir, run, origin } = board
  const created = await run('session-create')
  const id = created.session.id
  expect(created.stage_url).toEndWith(`/s/${id}`)
  expect((await run('session-list')).sessions.map((s: Json) => s.id)).toEqual(['default', id])
  const document_hash = await draw(board, id)
  expect(await run('status')).toMatchObject({ session: 'default', shapes_count: 0 })
  expect(await run('session-rename', '--session', id, '--name', 'Mine')).toMatchObject({
    code: 'session_renamed',
    session: { name: 'Mine' },
  })
  const remove = async (session: string) => {
    const response = await fetch(`${origin}/api/sessions/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session }),
    })
    expect(response.status).toBe(200)
  }
  await remove('default')
  await run('stop')
  await board.start()
  expect(await run('status')).toMatchObject({ session: id, session_name: 'Mine', linked: false })
  const captured = await run('fetch', '--no-open')
  expect(captured).toMatchObject({ code: 'image_saved', session: id, document_hash })
  expect(captured.path).toContain(path.join('sessions', id))
  const out = path.join(dir, 'absent.png')
  expect((await run('fetch', '--session', 'default', '--out', out)).code).toBe('unknown_session')
  expect(fs.existsSync(out)).toBe(false)
  // The board's folder goes with it, and nothing its code link leads to.
  const home = path.join(dir, 'home')
  const code = fs.mkdtempSync(path.join(dir, 'code-'))
  const { folder } = folder_ensure(home, id, 'Mine', code)
  await remove(id)
  expect(fs.existsSync(folder)).toBe(false)
  expect(fs.existsSync(code)).toBe(true)
  expect(fs.existsSync(path.join(home, 'parts'))).toBe(true)
  expect((await run('session-list')).sessions).toEqual([])
  expect((await run('status')).code).toBe('no_boards')
  expect((await run('status', '--session', id)).code).toBe('unknown_session')
  const next = (await run('session-create')).session.id
  expect(next).not.toBe(id)
  expect((await run('status')).session).toBe(next)
}, 60_000)

// A linked board with one square, and a stage that answers as the Mac page does: a picture
// for shapes, nothing in an area. Each request it heard is kept.
async function render_board() {
  const board = await daemon()
  const { dir, run, origin, port } = board
  const file = path.join(dir, 'render-binding')
  const linked = await run('whiteboard-link', '--protocol', protocol, '--owner', 'r', '--out', file)
  expect(linked.code).toBe('linked')
  const session = String(linked.session)
  const render = (...args: string[]) => run('whiteboard-render', '--binding', file, ...args)
  const drawn = async () => (await run('status', '--session', session)).shapes_count === 1
  await test_pen_draw(port, 'shape:pen-r', drawn, session)
  const png = Buffer.from(png_blank()).toString('base64')
  const box = { id: 'shape:pen-r', type: 'geo', x: 0, y: 0, w: 10, h: 10 }
  const heard: Json[] = []
  const answer = (id: string, body: Json) =>
    fetch(`${origin}/api/render?session=${session}&request=${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const stage = (data: unknown) => {
    const asked = data as Json
    heard.push(asked)
    const bounds = { x: -32, y: -32, w: 74, h: 74 }
    const { document_hash } = asked
    const picture = { document_hash, bounds, scale: 2, shapes: [box], shapes_count: 1, png }
    void answer(asked.id, asked.area ? { error: 'nothing_there' } : picture)
  }
  const stage_open = () => test_stage_open(port, session, stage)
  return { board, linked, session, render, box, heard, answer, stage_open }
}

test('whiteboard-render asks the open stage and saves its picture with the boxes', async () => {
  const { board, session, render, box, heard, answer, stage_open } = await render_board()
  expect(await render()).toMatchObject({ code: 'usage_error', exit_code: 1 })
  expect((await render('--area', '0,0,0,1')).code).toBe('usage_error')

  // An id the board does not hold is told by the board, with no stage asked.
  expect(await render('--shapes', 'shape:pen-r,shape:gone', '--no-open')).toMatchObject({
    code: 'unknown_shapes',
    missing: ['shape:gone'],
  })
  expect(await render('--shapes', 'shape:pen-r', '--no-open')).toMatchObject({
    code: 'stage_closed',
    exit_code: 4,
  })
  const close = await stage_open()

  try {
    const out = path.join(board.dir, 'out', 'render.png')
    expect(await render('--shapes', 'shape:pen-r', '--out', out)).toEqual({
      status: 'success',
      code: 'render_saved',
      path: out,
      session,
      document_hash: (await board.run('status', '--session', session)).document_hash,
      bounds: { x: -32, y: -32, w: 74, h: 74 },
      scale: 2,
      width: 64,
      height: 64,
      shapes: [box],
      shapes_count: 1,
    })
    expect(fs.readFileSync(out)).toEqual(Buffer.from(png_blank()))
    expect(heard).toMatchObject([{ type: 'render', shapes: ['shape:pen-r'] }])
    const empty = await render('--area=-500,-500,10,10')
    expect(empty).toMatchObject({ code: 'area_empty', exit_code: 3 })

    // An answer comes once: a late one, or one to a request never made, finds nothing waiting.
    expect((await answer(heard[0]!.id, { error: 'nothing_there' })).status).toBe(404)
    expect((await answer('not-a-request', { error: 'nothing_there' })).status).toBe(400)
  } finally {
    close()
  }
}, 30_000)

test('whiteboard-render opens the board stage when none is open, as fetch does', async () => {
  const { board, linked, render, stage_open } = await render_board()
  const opened = path.join(board.dir, 'opened')
  const opener = '#!/bin/sh\nprintf "%s" "$1" > "$BOARD_DATA_DIR/opened"\n'

  for (const name of ['open', 'xdg-open']) fs.writeFileSync(path.join(board.dir, name), opener)

  const rendering = render('--shapes', 'shape:pen-r')

  for (let n = 0; n < 100 && !fs.existsSync(opened); n++) await Bun.sleep(50)

  // At an address that says an agent opened it: such a stage closes itself when it is done with.
  expect(fs.readFileSync(opened, 'utf8')).toBe(stage_lent_url(linked.stage_url))
  const close = await stage_open()

  try {
    const saved = await rendering
    expect(saved).toMatchObject({ code: 'render_saved', width: 64, height: 64 })
    expect(fs.readFileSync(saved.path)).toEqual(Buffer.from(png_blank()))
  } finally {
    close()
  }
}, 30_000)

async function assignment_pair(board: Awaited<ReturnType<typeof daemon>>, owner: string) {
  const file = path.join(board.dir, owner)
  const link = () =>
    board.run('whiteboard-link', '--protocol', protocol, '--owner', owner, '--out', file)
  const linked = await link()
  expect(linked.code).toBe('linked')
  const session = String(linked.session)
  const base = `${board.origin}/api/whiteboard`

  // A page with the board's link: it reads and sends without any credential.
  const headers = { 'content-type': 'application/json' }
  const chat = async (id = session) => fetch(`${base}/chat?session=${id}`, { headers })
  const send = async (digit = '1') =>
    fetch(`${base}/event/v2?session=${session}`, {
      headers,
      method: 'POST',
      body: JSON.stringify({
        kind: 'sketch_notify',
        text: digit === '1' ? owner : `${owner} history`,
        request_id: `00000000-0001-7aaa-8000-00000000000${digit}`,
        include_sketch: false,
      }),
    })
  const hash = await draw(board, session)
  const prior = await (await send('0')).json()
  const poll = await board.run('whiteboard-poll', '--protocol', protocol, '--binding', file)
  expect(poll.events).toMatchObject([{ id: prior.id }])
  const ack = ['whiteboard-ack', '--binding', file, '--event', prior.id]
  expect((await board.run(...ack, '--state', 'received')).code).toBe('acknowledged')
  expect(
    (await board.run(...ack, '--state', 'updated', '--message', `Answered ${owner}`)).code,
  ).toBe('acknowledged')
  expect((await send()).status).toBe(200)

  // Rechecking an existing binding must not deliver a message to a nonexistent listener.
  expect((await link()).code).toBe('linked')
  const history = (await (await chat()).json()).items
  return { session, file, owner, chat, hash, send, history }
}

test('CLI selects by id and preserves both queues and pairing across restart', async () => {
  const board = await daemon()
  const { dir, run } = board
  const source = await assignment_pair(board, 'source')
  const target = await assignment_pair(board, 'target')
  expect(source.hash).not.toBe(target.hash)
  const ids = (await run('session-list')).sessions.map((item: Json) => item.id)
  expect(ids).toEqual(['default', source.session, target.session])
  const selection = ['--owner', source.owner, '--target', `${board.origin}/s/${target.session}`]
  const before = fs.readFileSync(path.join(dir, 'sessions.registry'))
  const plan = await run('whiteboard-inspect', ...selection)
  expect(plan.deliveries[0]).toMatchObject({ session: target.session, unpolled: 1, queued: 0 })
  expect(plan).toMatchObject({
    code: 'inspected',
    session: target.session,
    leave: source.session,
    displace: target.owner,
  })
  const out = path.join(dir, 'new-binding')
  const args = ['whiteboard-attach', ...selection, '--revision', plan.revision, '--out', out]

  for (const flags of [[], ['--leave', source.session], ['--displace', target.owner]]) {
    expect((await run(...args, ...flags)).code).toBe('confirmation_required')
  }

  expect(fs.readFileSync(path.join(dir, 'sessions.registry'))).toEqual(before)
  expect(fs.existsSync(out)).toBe(false)
  const confirm = ['--leave', source.session, '--displace', target.owner, '--interrupt', '~']
  const race = await Promise.all([
    run(...args, ...confirm),
    run(...args.slice(0, -1), path.join(dir, 'other-binding'), ...confirm),
  ])
  expect(race.map((r) => r.code).sort()).toEqual(['assignment_changed', 'attached'])
  const binding = race[0]!.code === 'attached' ? out : path.join(dir, 'other-binding')
  expect(race.find((r) => r.code === 'attached')).toEqual({
    status: 'success',
    code: 'attached',
    session: target.session,
  })
  expect(fs.statSync(binding).mode & 0o777).toBe(0o600)
  await run('stop')
  await board.start()
  const poll = (file: string) => run('whiteboard-poll', '--binding', file, '--protocol', protocol)

  for (const prior of [source, target]) {
    expect((await poll(prior.file)).code).toBe('not_authorized')
    expect((await run('status', '--session', prior.session)).document_hash).toBe(prior.hash)
  }

  const received = (await poll(binding)).events
  expect(received.map((event: Json) => event.text)).toEqual([target.owner])
  expect((await target.chat(source.session)).status).toBe(403)
  expect((await (await target.chat()).json()).items).toEqual(target.history)
  expect((await (await target.send()).json()).id).toBe(received[0].id)
  const pickup = ['--owner', 'new-host', '--target', source.session]
  const vacant = await run('whiteboard-inspect', ...pickup)
  expect(vacant).toMatchObject({ leave: null, displace: null })
  const third = path.join(dir, 'third')
  expect(
    (await run('whiteboard-attach', ...pickup, '--revision', vacant.revision, '--out', third,
      '--leave', '~', '--displace', '~', '--interrupt', '~')).code,
  ).toBe('attached')
  expect((await poll(third)).events.map((e: Json) => e.text)).toEqual(['source'])
  expect((await (await source.chat()).json()).items).toEqual(source.history)
  expect((await run('session-list')).sessions.map((item: Json) => item.id)).toEqual(ids)
}, 120_000)

test('a dead listener needs exact human confirmation, never replay of exposed work', async () => {
  const board = await daemon()
  const { dir, run } = board
  const old = await assignment_pair(board, 'old')
  expect((await old.send('2')).status).toBe(200)
  expect((await old.send('3')).status).toBe(200)
  const poll = (file: string) => run('whiteboard-poll', '--binding', file, '--protocol', protocol)
  const { events } = await poll(old.file)
  const select = ['--owner', 'incoming', '--target', old.session]
  const inspect = () => run('whiteboard-inspect', ...select)
  const out = path.join(dir, 'replacement')
  const initial = await inspect()
  const attach = (revision: string, interrupt: string) => run('whiteboard-attach', ...select,
    '--revision', revision, '--out', out, '--leave', '~', '--displace', old.owner,
    '--interrupt', interrupt)
  expect((await attach(initial.revision, '~')).code).toBe('event_in_flight')
  expect(initial.deliveries).toEqual([
    { session: old.session, queued: 3, unpolled: 0, received: 0, working: 0 },
  ])
  expect(initial.interrupted).toEqual(events.map((e: Json) => ({
    session: old.session, id: e.id, state: 'queued',
  })))
  expect(JSON.stringify(initial)).not.toContain('old history')

  // Even a repeat poll with no state transition means the listener may have come back.
  expect((await poll(old.file)).events).toHaveLength(3)
  expect((await attach(initial.revision, initial.recovery)).code).toBe('assignment_changed')
  const stale = await inspect()
  const unpolled = await (await old.send('4')).json()
  const history = async () => (await old.chat()).json()
  const before = await history()
  const plan = await inspect()
  expect(plan.deliveries[0].unpolled).toBe(1)

  for (const token of [stale.recovery, '0'.repeat(64)]) {
    expect((await attach(plan.revision, token)).code).toBe('assignment_changed')
    expect(await history()).toEqual(before)
    expect(fs.existsSync(out)).toBe(false)
  }

  expect((await attach(plan.revision, plan.recovery)).code).toBe('attached')
  await run('stop')
  await board.start()
  const late = ['whiteboard-ack', '--binding', old.file, '--event', events[0].id]
  expect((await run(...late, '--state', 'received')).code).toBe('not_authorized')
  const after = await history()
  expect(after.answers_count).toBe(before.answers_count)
  expect(after.items).toHaveLength(before.items.length)
  expect(after.items[0]).toEqual(before.items[0])

  for (const i of [1, 2, 3]) {
    expect(after.items[i]).toEqual({
      ...before.items[i],
      state: 'failed',
      status: 'Interrupted by handoff',
    })
    expect(after.items[i].reply).toBeNull()
    expect(after.items[i].answer_seq).toBeNull()
  }

  expect(after.items[4]).toEqual(before.items[4])
  expect((await (await old.send()).json()).id).toBe(events[0].id)
  const fresh = await (await old.send('5')).json()
  expect((await poll(out)).events.map((e: Json) => e.id)).toEqual([unpolled.id, fresh.id])
}, 60_000)

test('a project files boards without changing them, and survives a restart', async () => {
  const board = await daemon()
  const { run } = board
  const tempo = (await run('project-create', '--name', 'Tempo')).project.id
  const inside = (await run('session-create', '--name', 'FastBridge', '--project', tempo)).session
  const loose = (await run('session-create', '--name', 'testing board')).session
  expect(await run('project-list')).toMatchObject({
    projects: [{ id: tempo, name: 'Tempo', boards: [inside.id] }],
    loose: [loose.id, 'default'],
  })
  expect(await run('session-move', '--session', loose.id, '--project', tempo)).toMatchObject({
    code: 'session_moved',
    project: { id: tempo, boards: [loose.id, inside.id] },
  })
  expect(await run('session-move', '--session', inside.id, '--loose')).toMatchObject({
    code: 'session_moved',
    project: null,
  })
  expect((await run('session-move', '--session', inside.id)).code).toBe('usage_error')
  const both = ['--project', tempo, '--loose']
  expect((await run('session-move', '--session', inside.id, ...both)).code).toBe('usage_error')
  const unknown = ['--session', inside.id, '--project', 'f'.repeat(16)]
  expect((await run('session-move', ...unknown)).code).toBe('unknown_project')
  expect((await run('project-create')).code).toBe('usage_error')

  // The boards are the boards they were: same ids, names and addresses.
  const sessions = (await run('session-list')).sessions
  expect(sessions.map((s: Json) => [s.id, s.name])).toEqual([
    ['default', null],
    [inside.id, 'FastBridge'],
    [loose.id, 'testing board'],
  ])

  expect((await run('stop')).code).toBe('stopped')
  await board.start()
  expect((await run('project-list')).projects).toMatchObject([{ id: tempo, boards: [loose.id] }])
}, 60_000)

test('a project goes inside another and back to the top, never inside itself', async () => {
  const { run } = await daemon()
  const work = (await run('project-create', '--name', 'Work')).project.id
  const tempo = (await run('project-create', '--name', 'Tempo', '--in', work)).project
  expect(tempo).toMatchObject({ name: 'Tempo', parent: work })
  const inside = (await run('session-create', '--name', 'FastBridge', '--project', tempo.id))
  expect((await run('project-list')).projects).toMatchObject([
    { id: tempo.id, parent: work, boards: [inside.session.id] },
    { id: work, boards: [] },
  ])

  const into_itself = ['--project', work, '--in', tempo.id]
  expect((await run('project-move', ...into_itself)).code).toBe('project_inside')
  expect(await run('project-move', '--project', tempo.id, '--top')).toMatchObject({
    code: 'project_moved',
    project: { id: tempo.id },
  })
  expect((await run('project-list')).projects[0].parent).toBeUndefined()
  expect(await run('project-move', '--project', work, '--in', tempo.id)).toMatchObject({
    project: { id: work, parent: tempo.id },
  })
  expect((await run('project-move', '--project', work)).code).toBe('usage_error')
  const unknown = ['--project', work, '--in', 'f'.repeat(16)]
  expect((await run('project-move', ...unknown)).code).toBe('unknown_project')
  const nowhere = ['--name', 'X', '--in', 'f'.repeat(16)]
  expect((await run('project-create', ...nowhere)).code).toBe('unknown_project')
}, 60_000)

test('inspect accepts an exact id or local stage, never a label or arbitrary URL', async () => {
  const { run, port } = await daemon()
  const first = await run('session-create', '--name', 'Notes')
  const second = await run('session-create', '--name', 'Notes')
  const list = (await run('session-list')).sessions.filter((s: Json) => s.name === 'Notes')
  expect(list.map((s: Json) => s.id)).toEqual([first.session.id, second.session.id])
  expect(list.map((s: Json) => s.label)).toEqual(list.map((s: Json) => `Notes (${s.id})`))
  const inspect = (target: string) =>
    run('whiteboard-inspect', '--owner', 'next', '--target', target)
  expect((await inspect(list[1].stage_url)).session).toBe(second.session.id)
  const stage = `/s/${second.session.id}`

  for (const target of [
    'Notes',
    `https://example.invalid${stage}`,
    `http://localhost:0${stage}`,
    `http://localhost:${port}${stage}/draw`,
    `${list[1].stage_url}#pair=ignored`,
    `${list[1].stage_url}?session=${first.session.id}`,
  ]) {
    expect((await inspect(target)).code).toBe('usage_error')
  }

  expect((await inspect('default')).code).toBe('personal_board')
  expect((await inspect('ffffffffffffffff')).code).toBe('unknown_session')
  await run('stop')
  expect((await inspect(second.session.id)).code).toBe('not_running')
  expect((await run('status')).code).toBe('not_running')
}, 30_000)

async function host_link() {
  const { dir, run, origin, start } = await daemon()
  const file = path.join(dir, 'private', 'binding.json')
  const args = ['whiteboard-link', '--protocol', protocol, '--owner', 'cli-test', '--out', file]
  const linked = await run(...args)
  expect(linked).toMatchObject({ code: 'linked', native: true, protocol: whiteboard_protocol })
  const { session } = linked
  const binding = fs.readFileSync(file, 'utf8')
  expect(JSON.stringify(linked)).not.toContain(JSON.parse(binding).token)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  const bound = (action: string, ...fields: string[]) =>
    run(`whiteboard-${action}`, '--binding', file, ...fields)
  return { dir, run, origin, start, file, args, session, binding, bound }
}

test('explicit relink distinguishes a deleted board from a rejected host key', async () => {
  const { file, args, run, session, binding, origin, bound } = await host_link()
  const wrong = JSON.stringify({ ...JSON.parse(binding), token: '0'.repeat(64) })
  fs.writeFileSync(file, wrong)
  expect((await run(...args)).code).toBe('not_authorized')
  expect(fs.readFileSync(file, 'utf8') === wrong).toBe(true)
  fs.writeFileSync(file, binding)

  const removed = await fetch(`${origin}/api/sessions/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session }),
  })
  expect(removed.status).toBe(200)
  expect((await bound('poll', '--protocol', protocol)).code).toBe('not_authorized')

  const result = await run(...args)
  expect(result).toMatchObject({
    status: 'failure',
    code: 'binding_session_missing',
    session,
    exit_code: 1,
    next_action: { action: 'ask_human' },
  })
  expect(result.next_action.message).toContain('new private binding path')
  expect(JSON.stringify(result).includes(JSON.parse(binding).token)).toBe(false)
  expect(fs.readFileSync(file, 'utf8') === binding).toBe(true)
  expect((await run('session-list')).sessions.map((s: Json) => s.id)).toEqual(['default'])
}, 30_000)

// An agent names its binding and files from the folder it works in. What it is told back is
// enough for the next step: the reason a file failed, the field a record lacks, the hashes an
// edit wrote and every record a delete would leave behind.
test('paths are read from the folder a command runs in; edits say what to do next', async () => {
  const { dir, file, session } = await host_link()
  const run = async (...args: string[]) => (await cli_from(dir, dir, ...args, '--json')).json
  const relative = path.relative(dir, file)
  expect(relative).toBe(path.join('private', 'binding.json'))
  const read = await run('whiteboard-scene', '--binding', relative, '--out', 'scene.json')
  const scene_path = path.join(dir, 'scene.json')
  expect(read).toMatchObject({ code: 'scene_read', session, scene_path })
  expect((await run('whiteboard-directives', '--binding', relative)).argv.scene).toContain(file)

  const gone = await run('whiteboard-scene', '--binding', path.join('private', 'gone.json'))
  expect(gone).toMatchObject({ code: 'whiteboard_io', exit_code: 1 })
  expect(gone.reason).toContain(path.join(dir, 'private', 'gone.json'))
  expect(gone.message).toContain(gone.reason)

  const edit = async (name: string, value: object) => {
    const body = { base_sequence: read.base_sequence, adds: [], updates: [], deletes: [], ...value }
    fs.writeFileSync(path.join(dir, name), JSON.stringify(body))
    return run('whiteboard-edit', '--binding', relative, '--file', name)
  }
  const zigzag = await edit('zigzag.json', {
    adds: [{ id: 'shape:new-z', type: 'geo', props: { dash: 'zigzag' } }],
  })
  expect(zigzag).toMatchObject({ code: 'invalid_records', exit_code: 1 })
  expect(zigzag.reason).toContain('props.dash')

  const drawn = await edit('drawn.json', {
    adds: [
      { id: 'shape:new-group', type: 'group' },
      { id: 'shape:new-box', type: 'geo', parentId: 'shape:new-group', props: { text: 'hi' } },
    ],
  })
  expect(drawn).toMatchObject({ code: 'edit_written', base_sequence: read.base_sequence + 1 })
  const [group, box] = drawn.minted.map((pair: Json) => pair.id)
  expect(Object.keys(drawn.hashes).sort()).toEqual([group, box].sort())

  const alone = await edit('alone.json', {
    base_sequence: drawn.base_sequence,
    deletes: [{ id: group, base_hash: drawn.hashes[group] }],
  })
  expect(alone).toMatchObject({ code: 'conflict', exit_code: 5, missing_count: 1 })
  expect(alone.missing).toEqual([{ id: box, base_hash: drawn.hashes[box] }])
  const whole = await edit('whole.json', {
    base_sequence: drawn.base_sequence,
    deletes: [{ id: group, base_hash: drawn.hashes[group] }, ...alone.missing],
  })
  expect(whole).toMatchObject({ code: 'edit_written', hashes: {} })
}, 30_000)

test('whiteboard-video saves a delivered video whole, and never one unlike its hash', async () => {
  const { dir, origin, session, bound } = await host_link()
  const head = Buffer.from('\0\0\0\x18ftypisom', 'latin1')
  const bytes = Buffer.concat([head, Buffer.alloc(300_000, 7)])
  const visit = (action: string, type: string, body: Blob | string) =>
    fetch(`${origin}/api/whiteboard/${action}?session=${session}`, {
      method: 'POST',
      headers: { 'content-type': type },
      body,
    })
  const kept = await visit('video', 'video/mp4', new Blob([new Uint8Array(bytes)]))
  expect(kept.status).toBe(200)
  const video = { session, ...(await kept.json()).video }
  const message = {
    kind: 'sketch_notify',
    include_sketch: false,
    request_id: '00000000-0003-7aaa-8000-000000000003',
    text: 'Why does it wobble?',
    video,
  }
  expect((await visit('event/v2', 'application/json', JSON.stringify(message))).status).toBe(200)
  const [event] = (await bound('poll', '--protocol', protocol)).events
  expect(event.video).toEqual(video)

  const out = path.join(dir, 'private', 'film.mp4')
  expect(await bound('video', '--event', event.id, '--out', out)).toMatchObject({
    code: 'video_saved',
    path: out,
    bytes: bytes.length,
    sha256: video.sha256,
  })
  expect(fs.readFileSync(out).equals(bytes)).toBe(true)
  expect(fs.statSync(out).mode & 0o777).toBe(0o600)
  expect((await bound('video', '--event', event.id, '--out', out)).exit_code).toBe(1)
  expect(fs.readFileSync(out).equals(bytes)).toBe(true)

  // The board's copy no longer matches its hash: nothing is saved.
  const [stored] = [...new Bun.Glob(`**/videos/${video.sha256}`).scanSync({ cwd: dir })]
  const file = path.join(dir, stored!)
  const changed = Buffer.from(bytes)
  changed[1000] = 8
  fs.writeFileSync(file, changed)
  const other = path.join(dir, 'private', 'other.mp4')
  const refused = await bound('video', '--event', event.id, '--out', other)
  expect(refused).toMatchObject({ code: 'video_unavailable', exit_code: 1 })
  expect(fs.existsSync(other)).toBe(false)

  // Answered, the video goes from the board.
  expect((await bound('ack', '--event', event.id, '--state', 'received')).code).toBe('acknowledged')
  const answer = ['--message', 'The hinge wobbles.']
  expect((await bound('ack', '--event', event.id, '--state', 'updated', ...answer)).state).toBe(
    'updated',
  )
  expect(fs.existsSync(file)).toBe(false)
  expect((await bound('video', '--event', event.id, '--out', other)).code).toBe(
    'video_unavailable',
  )
}, 30_000)

test('protocol 4 host links, polls, answers and reopens its private native room', async () => {
  const { dir, run, origin, start, file, args, session, binding, bound } = await host_link()
  const poll = () => bound('poll', '--protocol', protocol)
  const base = `${origin}/api/whiteboard`
  const pad = (action: string, body?: Json) =>
    fetch(`${base}/${action}?session=${session}`, {
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    })
  const text = 'Say the gateway times out instead'
  const kind = 'sketch_notify'
  expect(
    (
      await pad('event/v2', {
        kind,
        text,
        include_sketch: false,
        request_id: '00000000-0001-7aaa-8000-000000000001',
      })
    ).status,
  ).toBe(200)
  const { document_hash } = await run('status', '--session', session)
  expect(
    (
      await pad('event/v2', {
        kind,
        sketch_hash: document_hash,
        include_sketch: true,
        request_id: '00000000-0002-7aaa-8000-000000000002',
      })
    ).status,
  ).toBe(200)
  const events = (await poll()).events
  expect(events).toMatchObject([{ include_sketch: false, text }, { include_sketch: true }])
  const ack = (state: string, ...message: string[]) =>
    bound('ack', '--event', events[0].id, '--state', state, ...message)
  expect((await ack('received')).code).toBe('acknowledged')
  expect((await ack('working', '--message', 'Reading')).state).toBe('working')
  expect((await ack('working', '--message', 'x'.repeat(281))).code).toBe('usage_error')
  expect((await ack('updated', '--message', '🌱'.repeat(4001))).code).toBe('usage_error')
  const answer = 'The lower path loses fewer orders.\nI drew nothing.'
  expect((await ack('updated', '--message', answer)).state).toBe('updated')
  await run('stop')
  await start()
  expect(await run(...args, '--native')).toMatchObject({ code: 'linked', native: true, session })
  expect(fs.readFileSync(file, 'utf8')).toBe(binding)
  expect((await poll()).events.map((e: Json) => e.id)).toEqual([events[1].id])
  expect((await (await pad('chat')).json()).items[0]).toMatchObject({ text, reply: answer })
  expect(await bound('scene', '--out', path.join(dir, 'scene'))).toMatchObject({
    code: 'scene_read',
    session,
  })
  const wrong = path.join(dir, 'private', 'wrong')
  fs.writeFileSync(wrong, JSON.stringify({ ...JSON.parse(binding), token: '0'.repeat(64) }), {
    mode: 0o600,
  })
  const out = path.join(dir, 'must-not-exist')
  expect((await run('whiteboard-scene', '--binding', wrong, '--out', out)).code).toBe(
    'not_authorized',
  )
  expect(fs.existsSync(out)).toBe(false)
}, 60_000)

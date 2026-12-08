// A native board, end to end: the real command line links it and edits it as a host does, the
// Mac stage shows it, and an iPad with its link draws on it with a pen and undoes with its Undo and
// Redo. The person draws a rough box; the agent tidies that same stroke in place; the person
// draws an arrow; Undo takes back the arrow, then the tidy, to the exact pressure the pen left;
// Redo brings both back in order. A stale agent edit is refused without touching the scene.
//
// The room's own records are the verdict, read from the board as any client would; the stage
// is checked by what it paints.
//
// Run: bun run build && npx playwright test tests/native_board.e2e.ts

import { record_plain, segment_points, segments_free } from '../src/shared/ink_points'
import { expect, test, type Browser, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { marker_write } from './native_marker'
import { path_sync } from '../src/shared/constants'
import {
  action_ms,
  board_linked,
  chat_send,
  ipad_portrait,
  navigation_ms,
  pen_take,
  step,
  type Linked,
} from './whiteboard_board'

type Point = { x: number; y: number; z: number }
type Shape = { id: string; type: string; x: number; y: number; props: Record<string, any> }
type PenPoint = { x: number; y: number; force: number }

async function shapes(origin: string, session: string): Promise<Shape[]> {
  const response = await fetch(`${origin}/api/drawing.json?session=${session}`)
  expect(response.ok).toBe(true)
  const list = (await response.json()) as Shape[]
  return list.sort((a, b) => a.id.localeCompare(b.id))
}

function points(shape: Shape | undefined): Point[] | null {
  return shape === undefined ? null : (shape.props.segments[0].points as Point[])
}

// A pen pressed at the first point, carried through the rest with their own pressure, lifted.
async function pen(ipad: Page, path_points: readonly PenPoint[]): Promise<void> {
  const cdp = await ipad.context().newCDPSession(ipad)

  try {
    for (const [index, point] of path_points.entries()) {
      const last = index === path_points.length - 1
      const type = index === 0 ? 'mousePressed' : last ? 'mouseReleased' : 'mouseMoved'
      await cdp.send('Input.dispatchMouseEvent', {
        type,
        x: point.x,
        y: point.y,
        button: 'left',
        buttons: last ? 0 : 1,
        pointerType: 'pen',
        force: point.force,
        clickCount: 1,
      })
    }
  } finally {
    await cdp.detach()
  }
}

// The outline the stage paints for a shape: what a person watching the Mac sees change.
async function painted(stage: Page, id: string): Promise<string> {
  const outline = stage.locator(`.surface .tl-shape[data-shape-id="${id}"] path`).first()
  return (await outline.getAttribute('d')) ?? ''
}

const rough_box: PenPoint[] = [
  { x: 320, y: 320, force: 0.2 },
  { x: 420, y: 316, force: 0.45 },
  { x: 522, y: 326, force: 0.7 },
  { x: 518, y: 400, force: 0.55 },
  { x: 526, y: 470, force: 0.35 },
  { x: 420, y: 476, force: 0.6 },
  { x: 316, y: 468, force: 0.8 },
  { x: 324, y: 396, force: 0.4 },
  { x: 321, y: 322, force: 0.3 },
]

const arrow: PenPoint[] = [
  { x: 340, y: 640, force: 0.5 },
  { x: 440, y: 642, force: 0.6 },
  { x: 540, y: 640, force: 0.5 },
  { x: 510, y: 615, force: 0.4 },
  { x: 540, y: 640, force: 0.5 },
  { x: 512, y: 668, force: 0.4 },
]

test('one finger tap undoes an agent move of two pen strokes together', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, origin, session, root, bound }) => {
    await pen(ipad, rough_box)
    await pen(ipad, arrow)
    const drawing = () => shapes(origin, session)
    await expect
      .poll(async () => (await drawing()).map((s) => s.props.isComplete))
      .toEqual([true, true])
    const before = await drawing()
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const moved = before.map((s) => ({ ...s, x: s.x + 100 }))
    const file = path.join(root, 'move-pair.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        base_sequence: scene.base_sequence,
        adds: [],
        deletes: [],
        updates: moved.map((record) => ({ record, base_hash: scene.hashes[record.id] })),
      }),
    )
    expect(bound('edit', '--file', file).code).toBe('edit_written')
    const check = async (expected: Shape[]) => {
      await expect.poll(drawing).toEqual(expected)

      for (const client of [ipad, stage]) {
        const editor = await canvas_editor(client)

        try {
          for (const shape of expected) {
            await expect
              .poll(async () =>
                record_plain(
                  await editor.evaluate((e, id) => e.getShape(id), shape.id as `shape:${string}`),
                ),
              )
              .toEqual(shape)
          }
        } finally {
          await editor.dispose()
        }
      }
    }
    await check(moved)
    await ipad.getByRole('button', { name: 'Undo', exact: true }).tap()
    await check(before)
    await ipad.getByRole('button', { name: 'Redo', exact: true }).tap()
    await check(moved)
  })
})

test('two finger taps undo two edits while the board answer is delayed', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, origin, session, root, bound }) => {
    await pen(ipad, rough_box)
    const drawing = () => shapes(origin, session)
    await expect.poll(async () => (await drawing())[0]?.props.isComplete).toBe(true)
    const rough = (await drawing())[0]!
    const outline = await painted(ipad, rough.id)
    await expect.poll(() => painted(stage, rough.id)).toBe(outline)
    const marker = marker_write(root, bound, 'Later', 200)
    const visible = (page: Page, id: string) => page.locator(`.surface [data-shape-id="${id}"]`)
    await expect(visible(ipad, marker).first()).toBeVisible()
    const button = ipad.getByRole('button', { name: 'Undo', exact: true })
    const box = (await button.boundingBox())!
    const tap = () => ipad.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    await ipad.route('**/native/revert?*', async (route) => {
      const answer = await route.fetch()
      await held
      await route.fulfill({ response: answer })
    })

    try {
      await tap()
      await expect(visible(ipad, marker)).toHaveCount(0)
      await expect(visible(stage, marker)).toHaveCount(0)
      expect(await drawing()).toEqual([rough])
      await tap()
    } finally {
      release()
    }

    await expect(visible(ipad, rough.id)).toHaveCount(0)
    await expect(visible(stage, rough.id)).toHaveCount(0)
    await expect.poll(drawing).toEqual([])
    await ipad.getByRole('button', { name: 'Redo', exact: true }).tap()
    await expect.poll(() => painted(ipad, rough.id)).toBe(outline)
    await expect.poll(() => painted(stage, rough.id)).toBe(outline)
    expect(await drawing()).toEqual([rough])
  })
})

test('a delayed finger Undo cannot revert behind a newer CLI edit', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, origin, session, root, bound }) => {
    const older = marker_write(root, bound, 'Older', 200)
    const shape = (page: Page, id: string) => page.locator(`.tl-shape[data-shape-id="${id}"]`)
    await expect(shape(ipad, older)).toBeVisible()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const route = '**/native/revert?*'
    await ipad.route(route, async (request) => {
      await held
      await request.continue()
    })
    const sent = ipad.waitForRequest(route)
    const answered = ipad.waitForResponse(route)
    const undo = ipad.getByRole('button', { name: 'Undo', exact: true })
    let newer: string
    let before: Shape[]

    try {
      await undo.tap()
      await sent
      newer = marker_write(root, bound, 'Newer', 400)
      await expect(shape(ipad, newer)).toBeVisible()
      before = await shapes(origin, session)
    } finally {
      release()
    }

    expect((await answered).status()).toBe(409)
    expect(await shapes(origin, session)).toEqual(before)

    for (const page of [ipad, stage]) {
      await expect(shape(page, older)).toBeVisible()
      await expect(shape(page, newer)).toBeVisible()
    }

    // The rejected tap is not retargeted. One fresh tap now means the newer revision.
    await undo.tap()
    await expect(shape(ipad, newer)).toHaveCount(0)
    await expect(shape(stage, newer)).toHaveCount(0)
    expect(await shapes(origin, session)).toEqual(before.filter((s) => s.id === older))
  })
})

test('a disjoint agent edit during a pen stroke precedes the completed stroke', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, root, bound, origin, session }) => {
    const cdp = await ipad.context().newCDPSession(ipad)
    const point = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number) =>
      cdp.send('Input.dispatchMouseEvent', {
        type,
        x,
        y: 420,
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        pointerType: 'pen',
        force: 0.5,
        clickCount: 1,
      })
    let marker: string

    try {
      await point('mousePressed', 320)
      await point('mouseMoved', 360)
      await expect
        .poll(async () => (await shapes(origin, session))[0]?.props.isComplete)
        .toBe(false)
      marker = marker_write(root, bound, 'During', 200)
      await expect(ipad.locator(`.tl-shape[data-shape-id="${marker}"]`)).toBeVisible()
      await point('mouseMoved', 420)
      await point('mouseReleased', 450)
    } finally {
      await cdp.detach()
    }

    const drawing = () => shapes(origin, session)
    const ink = async () => (await drawing()).find((s) => s.type === 'draw')
    await expect.poll(async () => (await ink())?.props.isComplete).toBe(true)
    const before = await drawing()
    const complete = (await ink())!
    const outline = await painted(ipad, complete.id)
    await expect.poll(() => painted(stage, complete.id)).toBe(outline)
    await ipad.getByRole('button', { name: 'Undo', exact: true }).tap()
    await expect.poll(drawing).toEqual(before.filter((s) => s.id === marker))

    for (const page of [ipad, stage]) {
      await expect(page.locator(`.tl-shape[data-shape-id="${complete.id}"]`)).toHaveCount(0)
    }

    await ipad.getByRole('button', { name: 'Redo', exact: true }).tap()
    await expect.poll(drawing).toEqual(before)

    for (const page of [ipad, stage]) {
      await expect.poll(() => painted(page, complete.id)).toBe(outline)
    }
  })
})

const note: PenPoint[] = [
  { x: 560, y: 820, force: 0.5 },
  { x: 620, y: 824, force: 0.6 },
  { x: 680, y: 818, force: 0.5 },
]

const dot: PenPoint[] = [
  { x: 560, y: 960, force: 0.5 },
  { x: 590, y: 966, force: 0.6 },
  { x: 620, y: 958, force: 0.5 },
]

// A second iPad on the board's same link, with its own profile.
async function pad_open(browser: Browser, address: string): Promise<Page> {
  const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  profile.setDefaultTimeout(action_ms)
  profile.setDefaultNavigationTimeout(navigation_ms)
  const page = await profile.newPage()
  await page.goto(address)
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  return page
}

// The shapes a page has put on screen, by id: what a person at that screen can see.
async function shown(page: Page): Promise<string[]> {
  const ids = await page
    .locator('.surface .tl-shape:not(.tl-shape-background)')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-shape-id') ?? ''))
  return ids.sort((a, b) => a.localeCompare(b))
}

// The shapes in a page's own editor, which holds strokes the board has not been sent yet.
async function held(page: Page): Promise<Shape[]> {
  const editor = await canvas_editor(page)

  try {
    const list = (await editor.evaluate((e) => e.getCurrentPageShapes())) as unknown as Shape[]
    return list.sort((a, b) => a.id.localeCompare(b.id))
  } finally {
    await editor.dispose()
  }
}

// The agent moves one record in place, as an edit of the bytes it read.
function agent_move(root: string, bound: Linked['bound'], id: string, by: number): void {
  const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
  const record = scene.records.find((candidate: Shape) => candidate.id === id)
  const file = path.join(root, `move-${scene.base_sequence}.json`)
  const moved = { ...record, x: record.x + by }
  const updates = [{ record: moved, base_hash: scene.hashes[id] }]
  fs.writeFileSync(
    file,
    JSON.stringify({ base_sequence: scene.base_sequence, adds: [], deletes: [], updates }),
  )
  expect(bound('edit', '--file', file).code).toBe('edit_written')
}

// The reported fault at its own boundary: an iPad that was away while the agent and another
// iPad changed the board came back with Undo disabled, its strokes still there and nothing
// said. Here the board is restarted while the first iPad is offline, so the reconnect is a
// real one, and the history it must then walk is written out below by hand, step by step:
// what each tap leaves on the board, checked on the board and on all three screens.
test('revisions missed while away are placed in order: both iPads walk one history', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, origin, session, root, bound, cli }) => {
    const peer = await pad_open(browser, ipad.url())
    const drawing = () => shapes(origin, session)
    const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true })
    const redo = (page: Page) => page.getByRole('button', { name: 'Redo', exact: true })
    const sorted = (list: Shape[]) => [...list].sort((a, b) => a.id.localeCompare(b.id))

    // The board holds exactly these, and every screen shows exactly these.
    const left = async (expected: Shape[]) => {
      await expect.poll(drawing).toEqual(sorted(expected).map(record_plain))

      for (const page of [ipad, peer, stage]) {
        await expect.poll(() => shown(page)).toEqual(sorted(expected).map((s) => s.id))
      }
    }

    // The browser's offline mode stops requests but lets a WebSocket reconnect, so the sync
    // connection is refused here for as long as the iPad is away. The board's restart drops
    // the one it already has. A route reaches only sockets of a page loaded after it is set.
    let away = false
    await ipad.routeWebSocket(
      (url) => url.pathname === path_sync,
      (socket) => {
        if (away) void socket.close()
        else socket.connectToServer()
      },
    )
    await ipad.reload()
    await expect(undo(ipad)).toBeVisible()
    await pen_take(ipad)

    try {

      // Together: the person's box, the agent's move of that same stroke (1), an arrow.
      await pen(ipad, rough_box)
      await expect.poll(async () => (await drawing())[0]?.props.isComplete).toBe(true)
      const box = (await drawing())[0]!
      agent_move(root, bound, box.id, 100)
      const box_moved = { ...box, x: box.x + 100 }
      await left([box_moved])
      await pen(ipad, arrow)
      await expect
        .poll(async () => (await drawing()).map((s) => s.props.isComplete))
        .toEqual([true, true])
      const arrow_shape = (await drawing()).find((s) => s.id !== box.id)!
      await left([box_moved, arrow_shape])

      // Away. The person draws a note that stays, and a dot they undo, which Redo offers.
      away = true
      await ipad.context().setOffline(true)
      expect(cli('stop').status).toBe('success')
      expect(cli('start', '--port', new URL(origin).port, '--no-open').status).toBe('success')
      await pen(ipad, note)
      await expect.poll(async () => (await held(ipad)).length).toBe(3)
      await pen(ipad, dot)
      await expect.poll(async () => (await held(ipad)).length).toBe(4)
      await expect.poll(async () => (await held(ipad)).every((s) => s.props.isComplete)).toBe(true)
      await undo(ipad).tap()
      await expect.poll(async () => (await held(ipad)).length).toBe(3)
      await expect(redo(ipad)).toBeEnabled()
      const known = [box.id, arrow_shape.id]
      const note_shape = (await held(ipad)).find((s) => !known.includes(s.id))!

      // Meanwhile the agent adds a label (2) and moves it (3), and the other iPad undoes the
      // move (4). The first iPad hears of none of it.
      const label = marker_write(root, bound, 'WhileAway', 200)
      const label_near = (await drawing()).find((s) => s.id === label)!
      marker_write(root, bound, 'WhileAway', 400)
      const label_far = { ...label_near, x: 400 }
      await expect.poll(async () => (await held(peer)).find((s) => s.id === label)?.x).toBe(400)
      await undo(peer).tap()
      await expect.poll(drawing).toEqual(sorted([box_moved, arrow_shape, label_near]))

      // Back. Nothing is said, the note arrives, and Undo and Redo are both there.
      expect((await drawing()).map((s) => s.id)).not.toContain(note_shape.id)
      away = false
      await ipad.context().setOffline(false)
      await left([box_moved, arrow_shape, note_shape, label_near])
      await expect(ipad.locator('.notice--floating')).toHaveCount(0)
      await expect(undo(ipad)).toBeEnabled()

      // Redo is the label's move, which the other iPad took back. It is never the dot: the
      // agent's label came after the dot was undone, and ended that branch.
      await redo(ipad).tap()
      await left([box_moved, arrow_shape, note_shape, label_far])
      await expect(redo(ipad)).toBeDisabled()
      await expect(redo(peer)).toBeDisabled()

      // Undo, newest first: the move, the label, the note, the arrow, the agent's move of
      // the box, the box. The agent's steps are the board's; the strokes are this iPad's.
      const walk: Shape[][] = [
        [box_moved, arrow_shape, note_shape, label_near],
        [box_moved, arrow_shape, note_shape],
        [box_moved, arrow_shape],
        [box_moved],
        [box],
        [],
      ]

      for (const expected of walk) {
        await expect(undo(ipad)).toBeEnabled()
        await undo(ipad).tap()
        await left(expected)
      }

      await expect(undo(ipad)).toBeDisabled()
      await expect(ipad.locator('.notice--floating')).toHaveCount(0)

      // The other iPad may redo the agent's move of the box, which was undone last. The box
      // is gone since, so the board refuses, says so there, and brings nothing back.
      await expect(undo(peer)).toBeDisabled()
      await redo(peer).tap()
      await expect(peer.locator('.notice--floating')).toContainText('has changed since')
      await expect(redo(peer)).toBeDisabled()
      await left([])
    } finally {
      await peer.context().close()
    }
  })
})

// The opt-in undo log: absent unless the address asks for it, then names and counts only, and
// a redraw that paints the same shapes again without changing the board.
test('the undo log is off unless asked for, and records no content', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, origin, session }) => {
    const panel = ipad.getByRole('complementary', { name: 'Undo log' })
    const lines = async () =>
      (await ipad.getByRole('textbox', { name: 'Undo log lines' }).inputValue()).split('\n')
    const events = async () => (await lines()).map((line) => line.split(' ')[1])
    await pen(ipad, rough_box)
    await expect.poll(async () => (await shapes(origin, session))[0]?.props.isComplete).toBe(true)
    await expect(panel).toHaveCount(0)
    await ipad.evaluate(() => {
      window.location.hash = '#undo-log'
    })
    await expect(panel).toBeVisible()
    await pen(ipad, arrow)
    await expect.poll(async () => (await shapes(origin, session)).length).toBe(2)
    await ipad.getByRole('button', { name: 'Undo', exact: true }).tap()
    await expect.poll(async () => (await shapes(origin, session)).length).toBe(1)
    await expect.poll(events).toEqual(['undo', 'stepped', 'painted'])
    const [tapped, stepped, painted_line] = await lines()
    expect(tapped).toContain('next=person/none')
    expect(tapped).toContain('store=2 nodes=2')
    expect(stepped).toContain('next=person/person')
    expect(painted_line).toContain('store=1 nodes=1 hidden=0 online=1')

    // Redraw paints the same shape again: one node before and after, and the board untouched.
    const before = await shapes(origin, session)
    await panel.getByRole('button', { name: 'Redraw', exact: true }).tap()
    await expect.poll(events).toEqual(['undo', 'stepped', 'painted', 'redraw', 'redrawn'])
    expect((await lines()).at(-1)).toContain('store=1 nodes=1 hidden=0 online=1')
    await expect(ipad.locator(`.surface .tl-shape[data-shape-id="${before[0]!.id}"]`)).toBeVisible()
    expect(await shapes(origin, session)).toEqual(before)

    // Every line is an event name and counts: no id, no coordinate, no text of the board.
    for (const line of await lines()) expect(line).toMatch(/^#\d+ [a-z_]+( [a-z]+=[a-z0-9/]+)+$/)

    await ipad.evaluate(() => {
      window.location.hash = ''
    })
    await expect(panel).toHaveCount(0)
  })
})

test('the agent tidies the person’s box in place, and one Undo and Redo walk both back', async ({
  browser,
}) => {
  await board_linked(browser, async ({ bound, ipad, stage, origin, session, root, linked }) => {
    expect(linked.native).toBe(true)
    const undo = ipad.getByRole('button', { name: 'Undo', exact: true })
    const redo = ipad.getByRole('button', { name: 'Redo', exact: true })
    let rough: Shape | null = null
    let tidied_points: Point[] = []
    let painted_rough = ''
    let edit_file = ''

    await step('the person draws a rough box with the pen', async () => {
      await pen(ipad, rough_box)
      await expect.poll(async () => (await shapes(origin, session))[0]?.props.isComplete).toBe(true)
      rough = (await shapes(origin, session))[0]!
      expect(rough.type).toBe('draw')
      const pressures = new Set(points(rough)!.map((point) => point.z))
      expect(pressures.size).toBeGreaterThan(1)

      // The live stage may still show a prefix of the stroke. A stage joining after pen-up
      // starts from the completed room record and cannot see that intermediate path.
      const reference = await browser.newPage({ viewport: stage.viewportSize() })

      try {
        reference.setDefaultTimeout(action_ms)
        await reference.goto(stage.url(), { timeout: navigation_ms })
        painted_rough = await painted(reference, rough.id)
        expect(painted_rough).not.toBe('')
      } finally {
        await reference.close()
      }

      await expect.poll(() => painted(stage, rough!.id)).toBe(painted_rough)
    })

    await step('the agent reads the scene and tidies the same stroke', async () => {
      const read = bound('scene')
      expect(read.status).toBe('success')
      const scene = JSON.parse(fs.readFileSync(read.scene_path, 'utf8'))
      const record = scene.records.find((r: Shape) => r.id === rough!.id)
      expect(record).toEqual(rough)
      const { w, h } = { w: 200, h: 150 }
      tidied_points = [
        { x: 0, y: 0, z: 0.5 },
        { x: w, y: 0, z: 0.5 },
        { x: w, y: h, z: 0.5 },
        { x: 0, y: h, z: 0.5 },
        { x: 0, y: 0, z: 0.5 },
      ]
      const tidied = {
        ...record,
        props: { ...record.props, segments: segments_free(tidied_points) },
      }
      edit_file = path.join(root, 'tidy.json')
      const edit = {
        base_sequence: scene.base_sequence,
        adds: [],
        updates: [{ record: tidied, base_hash: scene.hashes[record.id] }],
        deletes: [],
      }
      fs.writeFileSync(edit_file, JSON.stringify(edit))
      const written = bound('edit', '--file', edit_file)
      expect([written.code, written.sequence]).toEqual(['edit_written', 1])
      await expect
        .poll(async () => points((await shapes(origin, session))[0]))
        .toEqual(tidied_points)
      await expect.poll(() => painted(stage, rough!.id)).not.toBe(painted_rough)

      // Running the same file again is a retry: answered, and nothing applied twice.
      const again = bound('edit', '--file', edit_file)
      expect([again.code, again.sequence]).toEqual(['edit_replayed', 1])
    })

    await step('an agent edit of bytes that have changed is refused whole', async () => {
      const stale = JSON.parse(fs.readFileSync(edit_file, 'utf8'))
      stale.request_id = 'stale-edit-0001'
      stale.updates[0].record.x += 300
      const stale_file = path.join(root, 'stale.json')
      fs.writeFileSync(stale_file, JSON.stringify(stale))
      const refused = bound('edit', '--file', stale_file)
      expect([refused.status, refused.code]).toEqual(['failure', 'conflict'])
      expect(refused.message).toContain('stale_base')
      expect(points((await shapes(origin, session))[0])).toEqual(tidied_points)
    })

    let arrow_shape: Shape | null = null

    await step('the person draws an arrow', async () => {
      await pen(ipad, arrow)
      const drawn = async () =>
        (await shapes(origin, session)).find((shape) => shape.id !== rough!.id)
      await expect.poll(async () => (await drawn())?.props.isComplete).toBe(true)
      arrow_shape = (await drawn())!
    })

    await step(
      'Undo takes back the arrow, then the tidy, to the pen’s exact pressure',
      async () => {
        await undo.click()
        await expect.poll(async () => (await shapes(origin, session)).length).toBe(1)
        expect(points((await shapes(origin, session))[0])).toEqual(tidied_points)
        await undo.click()
        await expect.poll(async () => (await shapes(origin, session))[0]).toEqual(rough)
        await expect.poll(() => painted(stage, rough!.id)).toBe(painted_rough)
      },
    )

    await step('Redo brings back the tidy, then the arrow, in order', async () => {
      await redo.click()
      await expect
        .poll(async () => points((await shapes(origin, session))[0]))
        .toEqual(tidied_points)
      expect(await shapes(origin, session)).toHaveLength(1)
      await redo.click()
      await expect.poll(async () => (await shapes(origin, session)).length).toBe(2)
      const now = await shapes(origin, session)
      expect(now.find((shape) => shape.id === arrow_shape!.id)).toEqual(arrow_shape)
      await expect(redo).toBeDisabled()
    })

    await step('a words-only request still names no sketch', async () => {
      const sent = ipad.waitForRequest((request) => request.url().includes('/event/v2?'))
      await chat_send(ipad, 'Use words only')
      const fields = (await sent).postDataJSON()
      expect(fields.include_sketch).toBe(false)
      expect(fields.sketch_hash).toBeUndefined()
      expect(bound('poll').events).toMatchObject([{ include_sketch: false }])
    })

    await step('a page elsewhere, or naming no board, cannot take a revision back', async () => {
      const before = await shapes(origin, session)
      const generation = await stage.evaluate(
        () => document.documentElement.dataset.boardGeneration!,
      )
      const revert = (route: string, from: string) =>
        stage.request.post(`${origin}/api/whiteboard/${route}`, {
          headers: { origin: from, 'x-board-generation': generation },
          data: { sequence: 3 },
        })
      const foreign = await revert(`native/revert?session=${session}`, 'http://elsewhere')
      expect(foreign.status()).toBe(403)
      expect((await revert('native/revert', origin)).status()).toBe(403)
      expect(await shapes(origin, session)).toEqual(before)
    })
  })
})

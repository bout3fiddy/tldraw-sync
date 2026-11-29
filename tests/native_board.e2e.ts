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

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { marker_write } from './native_marker'
import { action_ms, board_linked, chat_send, navigation_ms, step } from './whiteboard_board'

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
              .poll(() => editor.evaluate((e, id) => e.getShape(id), shape.id as `shape:${string}`))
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

test('after missed revisions a new pen stroke undoes without crossing the reconnect', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, origin, session, root, bound, cli }) => {
    const drawing = () => shapes(origin, session)
    await pen(ipad, rough_box)
    await expect.poll(async () => (await drawing())[0]?.props.isComplete).toBe(true)
    const rough = (await drawing())[0]!
    const outline = await painted(ipad, rough.id)
    await ipad.context().setOffline(true)
    expect(cli('stop').status).toBe('success')
    expect(cli('start', '--port', new URL(origin).port, '--no-open').status).toBe('success')
    const id = marker_write(root, bound, 'WhileAway', 200)
    marker_write(root, bound, 'WhileAway', 400)
    const before = await drawing()
    await ipad.context().setOffline(false)
    await expect(ipad.locator(`.tl-shape[data-shape-id="${id}"]`)).toBeVisible()
    const undo = ipad.getByRole('button', { name: 'Undo', exact: true })
    await expect(undo).toBeDisabled()
    await pen(ipad, arrow)
    const added = async () => (await drawing()).find((s) => !before.some((p) => p.id === s.id))
    await expect.poll(async () => (await added())?.props.isComplete).toBe(true)
    const latest = (await added())!
    await expect.poll(() => painted(stage, latest.id)).toBe(await painted(ipad, latest.id))
    await undo.tap()

    for (const page of [ipad, stage]) {
      await expect(page.locator(`.tl-shape[data-shape-id="${latest.id}"]`)).toHaveCount(0)
      await expect.poll(() => painted(page, rough.id)).toBe(outline)
    }

    await expect.poll(drawing).toEqual(before)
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
        props: { ...record.props, segments: [{ type: 'free', points: tidied_points }] },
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

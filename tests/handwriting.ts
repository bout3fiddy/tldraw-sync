import { expect, type CDPSession, type Page } from '@playwright/test'
import type { Editor, TLDrawShape, TLHistoryEntry, TLRecord } from 'tldraw'
import { canvas_editor } from './canvas_editor'
import { record_plain, segment_points, segment_points_count } from '../src/shared/ink_points'

type Point = readonly [x: number, y: number]
type Schedule = 'active tab' | 'no tabs' | 'missed pen-up'
type Canvas = Awaited<ReturnType<typeof canvas_editor>>
const ink_selector =
  '.surface .tl-shape[data-shape-type="draw"]:not([data-shape-id^="shape:scene-"])'

// One continuous flourish, then the downstrokes, arch and dots of “hi!”. The long version
// crosses the pinned draw tool's 600-point split; that is still only one pen contact.
function handwriting(split: boolean): readonly (readonly Point[])[] {
  const flourish = Array.from({ length: split ? 612 : 44 }, (_, i): Point => [
    280 + (i % 120 < 60 ? i % 60 : 60 - (i % 60)) * 3,
    570 + Math.round(9 * Math.sin(i / 5)),
  ])
  return [
    flourish,
    [
      [300, 490],
      [298, 510],
      [296, 530],
    ],
    [
      [297, 526],
      [304, 510],
      [310, 511],
      [313, 517],
      [311, 529],
    ],
    [
      [321, 513],
      [319, 529],
    ],
    [[321, 505]],
    [
      [333, 493],
      [332, 511],
      [332, 520],
    ],
    [[332, 529]],
  ]
}

export async function write_word(
  cdp: CDPSession,
  word: ReturnType<typeof handwriting>,
  palm: boolean,
) {
  for (const [index, points] of word.entries()) {
    if (palm && index === word.length - 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }

    for (let i = 0; i <= points.length; i++) {

      // A resting hand joins an already moving Pencil, then lifts before the final dot.
      if (palm && index === 0 && i === 12) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: 410, y: 760, radiusX: 26, radiusY: 18 }],
        })
      }

      const up = i === points.length
      const [x, y] = points[Math.min(i, points.length - 1)]!
      await cdp.send('Input.dispatchMouseEvent', {
        type: up ? 'mouseReleased' : i === 0 ? 'mousePressed' : 'mouseMoved',
        pointerType: 'pen',
        button: 'left',
        buttons: up ? 0 : 1,
        x,
        y,
        force: up ? 0 : 0.4 + (i % 3) * 0.1,
        clickCount: 1,
      })
    }
  }
}

async function finger(page: Page, name: string) {
  const button = page.getByRole('button', { name, exact: true })
  const box = await button.boundingBox()

  if (!box) throw Error(`Missing ${name} button`)

  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  return {
    tap: () => page.touchscreen.tap(x, y),

    // A fingertip centred inside the icon, but with a contact patch near the left edge.
    broad: async (cdp: CDPSession) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: x - 10, y, radiusX: 25, radiusY: 16 }],
      })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    },
  }
}

function records(editor: Editor) {
  return editor.getCurrentPageShapesSorted().filter((s) => !s.id.startsWith('shape:scene-'))
}

// Capture immutable pre-Undo records at finger-down, not by pausing the input generator
// between pen-up and the tap. No editor reads or callbacks on pen moves.
function observe(editor: Canvas) {
  return editor.evaluateHandle((e) => {
    const probe = { contacts: [] as number[], ink: [] as TLDrawShape[], stops: 0, target: '' }
    const events = new AbortController()

    for (const name of ['pointerdown', 'pointerup'] as const) {
      window.addEventListener(
        name,
        (ev) => {
          if (!ev.isTrusted) return

          if (ev.pointerType === 'pen') {
            probe.contacts.push(ev.pointerId * (name === 'pointerdown' ? 1 : -1))
            return
          }

          const target = ev.target

          if (name !== 'pointerdown' || !(target instanceof Element)) return

          if (target.closest('button')?.ariaLabel !== 'Undo') return

          events.abort()
          probe.target = target.tagName
          probe.ink = e
            .getCurrentPageShapesSorted()
            .filter((s) => !s.id.startsWith('shape:scene-')) as TLDrawShape[]

          // Diagnostic only: verify the actual pinned tool made one start mark per contact.
          type HistoryProbe = { debug(): { undos: TLHistoryEntry<TLRecord>[] } }
          const history = e['history'] as unknown as HistoryProbe
          probe.stops = history
            .debug()
            .undos.filter(
              (entry) => entry.type === 'stop' && entry.id.startsWith('[draw start]'),
            ).length
        },
        { capture: true, signal: events.signal },
      )
    }

    return probe
  })
}

function paint(page: Page) {
  return page.locator(ink_selector).evaluateAll((nodes) =>
    nodes
      .map((node) => ({
        id: node.getAttribute('data-shape-id'),
        paths: Array.from(node.querySelectorAll('path'), (p) => p.getAttribute('d')),
      }))
      .sort((a, b) => a.id!.localeCompare(b.id!)),
  )
}

async function ink_records(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  expect(response.ok).toBe(true)
  const shapes = (await response.json()) as TLDrawShape[]
  return shapes
    .filter((s) => !s.id.startsWith('shape:scene-'))
    .sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0))
}

async function pinch(page: Page, local: Canvas) {
  const zoom = await local.evaluate((e) => e.getZoomLevel())
  const cdp = await page.context().newCDPSession(page)
  const left = { x: 340, y: 820, id: 1 }
  const right = { x: 440, y: 820, id: 2 }

  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [left, right] })

    for (const dx of [20, 50, 80]) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { ...left, x: left.x - dx },
          { ...right, x: right.x + dx },
        ],
      })
    }

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => local.evaluate((e) => e.getZoomLevel())).toBeGreaterThan(zoom)
  } finally {
    await cdp.detach()
  }
}

async function first_undo(page: Page, local: Canvas, mode: Schedule) {
  const tab = mode !== 'no tabs'
  const undo = await finger(page, 'Undo')
  const word = handwriting(!tab)
  const probe = await observe(local)
  const cdp = await page.context().newCDPSession(page)

  try {
    if (mode === 'missed pen-up') {

      // Fault injection: Chromium releases the tip, but the draw tool misses its terminal event.
      await page.evaluate(() => {
        window.addEventListener('pointerup', (e) => e.stopPropagation(), {
          capture: true,
          once: true,
        })
      })
    }

    await write_word(cdp, word, mode === 'active tab')

    if (tab) await undo.broad(cdp)
    else await undo.tap()

    const { contacts, ink, stops, target } = await probe.jsonValue()
    expect(contacts).toEqual(word.flatMap(() => [contacts[0], -contacts[0]!]))
    expect(stops).toBe(word.length)
    expect(ink.length).toBe(tab ? stops : stops + 1)

    if (tab) expect(['svg', 'path']).toContain(target)
    else expect(segment_points_count(ink[0]!.props.segments[0]!)).toBeGreaterThan(600)

    for (const [i, points] of word.entries()) {
      if (!tab && !i) continue // The flourish is split across two shape-local origins.

      const record = ink[i + (tab ? 0 : 1)]!
      const [x, y] = points[0]!
      const actual = record.props.segments.flatMap((s) => segment_points(s).map((p) => [p.x, p.y]))
      expect(actual).toEqual(points.map(([px, py]) => [px - x, py - y]))
    }

    for (const s of ink) {
      expect(s.props.isPen && s.props.isComplete).toBe(true)
      expect(s.meta.view).toEqual(
        tab
          ? {
              visible_when: [
                { control: 'season', values: ['summer'] },
                { control: 'stage', values: ['plan'] },
                { control: 'labels', values: ['off'] },
              ],
            }
          : undefined,
      )
    }

    return { ink, stops }
  } finally {
    await cdp.detach()
    await probe.dispose()
  }
}

export async function handwriting_history(page: Page, peer: Page, url: string, mode: Schedule) {
  const [local, remote] = await Promise.all([canvas_editor(page), canvas_editor(peer)])
  const undo = await finger(page, 'Undo')
  const redo = await finger(page, 'Redo')

  try {
    expect(await local.evaluate((e) => e.getInstanceState().isPenMode)).toBe(true)
    const { ink, stops } = await first_undo(page, local, mode)
    // The board answers with points, as an agent reads them; the screens are read the same.
    const plain = ink.map(record_plain)
    const shown = async (e: typeof local) => (await e.evaluate(records)).map(record_plain)
    const saved = (n: number) => plain.slice(0, n === 0 ? 0 : n + ink.length - stops)
    const check = (n: number) =>
      Promise.all([
        expect.poll(() => ink_records(url)).toEqual(saved(n)),
        ...[local, remote].map((e) => expect.poll(() => shown(e)).toEqual(saved(n))),
      ])
    await check(stops - 1)

    for (const p of [page, peer]) await expect(p.locator(ink_selector)).toHaveCount(ink.length - 1)

    await redo.tap()
    await check(stops)
    await expect(page.locator(ink_selector)).toHaveCount(ink.length)
    const paths = await paint(page)

    for (const p of paths) expect(p.paths[0]).toBeTruthy()

    const prefix = async (n: number) => {
      const visible = paths.filter((p) => saved(n).some((s) => s.id === p.id))
      await Promise.all([
        check(n),
        ...[page, peer].map((p) => expect.poll(() => paint(p)).toEqual(visible)),
      ])
    }
    await prefix(stops)

    for (let i = stops - 1; i >= 0; i--) {
      await undo.tap()
      await prefix(i)
    }

    for (let i = 1; i <= stops; i++) {
      await redo.tap()
      await prefix(i)
    }

    // No sync or paint barrier between taps. The room may send a single network patch.

    for (let i = 0; i < 3; i++) await undo.tap()

    await prefix(stops - 3)

    for (let i = 0; i < 3; i++) await redo.tap()

    await prefix(stops)
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    if (mode === 'active tab') {
      await pinch(page, local)
      await check(stops)
    }
  } finally {
    await local.dispose()
    await remote.dispose()
  }
}

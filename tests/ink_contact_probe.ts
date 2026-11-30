// At each paint opportunity read the changed ink outline, not merely the dispatched input.
// The scripted hairpin reverses y; x always advances, so its furthest painted x is an
// unambiguous longitudinal gate. Spatial error at the turn is measured separately in pixels.
import type { Editor } from 'tldraw'
import type { CDPSession, Page } from '@playwright/test'
import { performance } from 'node:perf_hooks'

export const short_moves = 32
export const starts_x = 260
export const top = (stroke: number) => 944 + stroke * 9
export const position = (i: number) => ({

  // Alternate a narrow out-and-back hairpin (1 px lateral advance) and a wider sharp V.
  x: starts_x + Math.floor(i / 32) * 96 + Math.min(16, i % 32) + 5 * Math.max(0, (i % 32) - 16),
  y: 6 * Math.abs((i % 16) - 8) - 48,
})
export const force = (i: number) => [0.4, 0.6, 0.2][i % 3]!

export function pen(cdp: CDPSession, stroke: number, i: number, up = false) {
  const { x, y } = position(i)
  return cdp.send('Input.dispatchMouseEvent', {
    type: up ? 'mouseReleased' : i === 0 ? 'mousePressed' : 'mouseMoved',
    pointerType: 'pen',
    button: 'left',
    buttons: up ? 0 : 1,
    force: up ? 0 : force(i),
    x,
    y: top(stroke) + y,
    clickCount: 1,
  })
}

// Don't wait for the browser to acknowledge one move before sending the next. Otherwise a
// slower renderer gets a slower input device, and the worst input queue stalls disappear.
export async function stream(cdp: CDPSession, strokes: number, sustained: number) {
  const start = performance.now()
  const pending: Promise<unknown>[] = []
  let slot = 0

  for (let stroke = 1; stroke <= strokes; stroke++) {
    const count = stroke === strokes ? sustained : short_moves

    for (let i = 0; i <= count + 1; i++, slot++) {
      const delay = start + slot * 8 - performance.now()

      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))

      pending.push(pen(cdp, stroke, Math.min(i, count), i > count))
    }
  }

  await Promise.all(pending)
}

// Read the mounted provider like the tab undo journey, without exposing a production editor.
export function mounted_editor(page: Page) {
  return page.locator('.tl-canvas').evaluateHandle((canvas) => {
    type Fiber = { return: Fiber | null; memoizedProps?: { value?: Editor } }
    const key = Object.keys(canvas).find((k) => k.startsWith('__reactFiber$'))!
    let fiber = Reflect.get(canvas, key) as Fiber | null

    for (let i = 0; fiber && i < 100; i++, fiber = fiber.return) {
      const editor = fiber.memoizedProps?.value

      if (typeof editor?.getShape === 'function') return editor
    }

    throw Error('Missing mounted editor')
  })
}

// Instrument only warmup, never measured ink.
export async function count_geometry(page: Page) {
  const handle = await mounted_editor(page)

  try {
    await handle.evaluate((editor) => {
      let bounds = 0
      let visibility = 0
      const get = editor.getShapePageBounds
      const hidden = editor.isShapeHidden
      editor.getShapePageBounds = function (s) {
        if ((typeof s === 'string' ? s : s.id) === 'shape:scene-t0-0') bounds++

        return get.call(this, s)
      }
      editor.isShapeHidden = function (s) {
        if ((typeof s === 'string' ? s : s.id) === 'shape:scene-t0-0') visibility++

        return hidden.call(this, s)
      }
      Object.assign(window, {
        stop_geometry: () => {
          editor.getShapePageBounds = get
          editor.isShapeHidden = hidden
          return { bounds, visibility }
        },
      })
    })
  } finally {
    await handle.dispose()
  }
}

// Observe only this fixture's document pushes, on the test driver, not the renderer. All that
// survives a measurement is the number in flight and the times of their acknowledgements.
export function wire_probe(page: Page) {
  const pending = new Map<number, number>()
  const latency: number[] = []
  let recording = false
  let peak = 0
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      if (!recording || typeof payload !== 'string' || !payload.startsWith('{')) return

      const msg = JSON.parse(payload)

      if (msg.type !== 'push' || !msg.diff) return

      pending.set(msg.clientClock, performance.now())
      peak = Math.max(peak, pending.size)
    })
    socket.on('framereceived', ({ payload }) => {
      if (!recording || typeof payload !== 'string' || !payload.startsWith('{')) return

      const msg = JSON.parse(payload)

      for (const ack of msg.type === 'data' ? msg.data : [msg]) {
        if (ack.type !== 'push_result') continue

        const then = pending.get(ack.clientClock)

        if (then === undefined) continue

        latency.push(performance.now() - then)
        pending.delete(ack.clientClock)
      }
    })
  })
  return {
    start() {
      recording = true
    },
    stop() {
      recording = false
      return { latency, peak, pending: pending.size }
    },
  }
}

export async function trace_start(page: Page) {
  await page.evaluate(() => {
    type Sample = { x: number; y: number; ms: number }
    type Stroke = { y: number; samples: Sample[]; next: number; turn: number }
    const strokes: Stroke[] = []
    const events = new AbortController()
    const opts = { capture: true, signal: events.signal }
    const lag: number[] = []
    const turns: number[] = []
    const gaps: number[] = []
    const dirty = new Set<SVGPathElement>()
    let last = 0
    let frame = 0
    let coalesced = 0
    let captured = 0

    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.isTrusted && e.pointerType === 'pen')
          strokes.push({ y: e.clientY, samples: [], next: 0, turn: 10 })
      },
      opts,
    )
    window.addEventListener(
      'pointermove',
      (e) => {
        if (!e.isTrusted || e.buttons !== 1 || e.pointerType !== 'pen') return

        const samples = e.getCoalescedEvents?.() ?? []
        const stroke = strokes.at(-1)!
        captured += Number(e.target instanceof Element && e.target.hasPointerCapture(e.pointerId))
        coalesced += Math.max(0, samples.length - 1)

        for (const s of samples.length ? samples : [e]) {
          stroke.samples.push({ x: s.clientX, y: s.clientY, ms: s.timeStamp })
        }
      },
      opts,
    )
    const observer = new MutationObserver((changes) => {
      for (const { target } of changes) {
        if (target instanceof SVGPathElement && target.closest('[data-shape-type="draw"]')) {
          dirty.add(target)
        }
      }
    })
    observer.observe(document.querySelector('.tl-shapes')!, {
      subtree: true,
      attributes: true,
      attributeFilter: ['d'],
    })

    const tick = () => {
      const now = performance.now()

      if (last && strokes.length) gaps.push(now - last)

      last = now

      for (const path of dirty) {
        if (!path.isConnected) continue

        const matrix = path.getScreenCTM()
        const stroke = strokes.find((s) => matrix && Math.abs(matrix.f - s.y) < 2)

        if (!stroke || !matrix) continue

        const right = path.getBoundingClientRect().right

        while (stroke.next < stroke.samples.length) {
          const { x, ms } = stroke.samples[stroke.next]!

          if (right < x - 1) break

          lag.push(now - ms)

          stroke.next++
        }

        // Three samples into the return: the two hairpin legs are now 6 px apart. The
        // outline must actually cover the return leg, not simply have crossed the apex's x.
        while (stroke.turn < stroke.samples.length) {
          const s = stroke.samples[stroke.turn]!
          const local = new DOMPoint(s.x, s.y).matrixTransform(matrix.inverse())
          const covers = [-1, 0, 1].some((dx) =>
            path.isPointInFill(new DOMPoint(local.x + dx, local.y)),
          )

          if (!covers) break

          turns.push(now - s.ms)
          stroke.turn += 16
        }
      }

      dirty.clear()
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    Object.assign(window, {
      contact_stop: () => {
        events.abort()
        observer.disconnect()
        cancelAnimationFrame(frame)
        return {
          lag,
          turns,
          gaps,
          captured,
          coalesced,
          counts: strokes.map((s) => s.samples.length),
        }
      },
    })
  })
}

export function trace_stop(page: Page) {
  type Trace = {
    lag: number[]
    gaps: number[]
    turns: number[]
    counts: number[]
    coalesced: number
    captured: number
  }
  return page.evaluate(() => (window as unknown as { contact_stop(): Trace }).contact_stop())
}

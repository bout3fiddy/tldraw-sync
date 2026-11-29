import type { CDPSession, Page } from '@playwright/test'

export const moves = 48
export const pressure = (i: number) => [0.2, 0.4, 0.6][i % 3]!
export const point = (i: number) => ({ x: 240 + 8 * i, y: Math.round(36 * Math.sin(i / 3)) })

// Input travels through Chromium's native pointer pipeline, including pressure and pen capture.
export async function scribble(cdp: CDPSession, top: number) {
  for (let i = 0; i <= moves + 1; i++) {
    const up = i === moves + 1
    const { x, y } = point(Math.min(i, moves))
    await cdp.send('Input.dispatchMouseEvent', {
      type: up ? 'mouseReleased' : i === 0 ? 'mousePressed' : 'mouseMoved',
      pointerType: 'pen',
      button: 'left',
      buttons: up ? 0 : 1,
      force: up ? 0 : pressure(i),
      x,
      y: top + y,
      clickCount: 1,
    })
  }
}

// Sample only between real pressed pen moves. The first frame after a changed SVG path is a
// paint opportunity, not a physical display timestamp. Include the oldest outstanding move when
// multiple events contribute to the same render. Count view mark reads separately on warmup so
// instrumentation of the regression does not amplify its latency in the measured stroke.
export async function probe(page: Page, count_work: boolean) {
  await page.evaluate(
    ({ count_work, moves }) => {
      let delivered = 0
      let reads = 0
      let pending_ms = 0
      let previous_ms = 0
      let frame = 0
      let stopped = false
      const lag: number[] = []
      const gaps: number[] = []
      const events = new AbortController()
      const own = Object.hasOwn

      if (count_work) {
        Object.hasOwn = (object, key) => {

          // Exclude scene membership changes at pen down / up. Count actual mark checks made
          // on fixture shapes, not reads of a function's name or private SDK state.
          if (key === 'view' && delivered > 2 && delivered < moves && object.view?.on_tap) reads++

          return own(object, key)
        }
      }

      window.addEventListener(
        'pointermove',
        (event) => {
          if (!event.isTrusted || event.pointerType !== 'pen' || event.buttons !== 1) return

          if (delivered >= moves) throw Error('Unexpected pen move')

          delivered++

          if (!pending_ms) pending_ms = event.timeStamp
        },
        { capture: true, signal: events.signal },
      )

      const painted = new MutationObserver((changes) => {
        if (
          !pending_ms ||
          !changes.some(
            ({ target }) =>
              target instanceof SVGPathElement && target.closest('[data-shape-type="draw"]'),
          )
        )
          return

        const input_ms = pending_ms
        pending_ms = 0
        requestAnimationFrame(() => lag.push(performance.now() - input_ms))
      })
      painted.observe(document.querySelector('.tl-canvas')!, {
        subtree: true,
        attributes: true,
        attributeFilter: ['d'],
      })

      function tick(now: number) {
        if (delivered && !stopped && gaps.length < moves * 4) {
          if (previous_ms) gaps.push(now - previous_ms)

          previous_ms = now
        }

        if (!stopped) frame = requestAnimationFrame(tick)
      }

      frame = requestAnimationFrame(tick)
      window.addEventListener(
        'pointerup',
        () => {
          stopped = true
        },
        {
          capture: true,
          once: true,
          signal: events.signal,
        },
      )

      Object.assign(window, {
        ink_result: () => {
          stopped = true
          events.abort()
          painted.disconnect()
          cancelAnimationFrame(frame)

          if (count_work) Object.hasOwn = own

          return { delivered, reads, lag, gaps }
        },
      })
    },
    { count_work, moves },
  )
}

export function finish_probe(page: Page) {
  type Result = { delivered: number; reads: number; lag: number[]; gaps: number[] }
  return page.evaluate(() => (window as unknown as { ink_result(): Result }).ink_result())
}

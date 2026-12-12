import { expect, test } from 'bun:test'
import { comment_crop_bounds, ghost_ink_svg } from './comment_crop'

test('comment_crop_bounds pads strokes, keeps normal shapes, skips giant backdrops', () => {
  expect(comment_crop_bounds([], [])).toBeNull()

  const tiny = comment_crop_bounds([{ points: [{ x: 200, y: 200 }] }], [])
  expect(tiny).not.toBeNull()
  expect(tiny!.w).toBeGreaterThanOrEqual(260)
  expect(tiny!.h).toBeGreaterThanOrEqual(180)

  const with_normal = comment_crop_bounds(
    [{ points: [{ x: 100, y: 100 }, { x: 160, y: 120 }] }],
    [{ minX: 80, minY: 80, maxX: 380, maxY: 220 }],
  )
  expect(with_normal!.minX).toBeLessThan(80)
  expect(with_normal!.maxX).toBeGreaterThan(380)

  // A giant 1600x1200 screenshot backdrop should not pull the crop out to 1600px wide.
  const on_giant = comment_crop_bounds(
    [{ points: [{ x: 400, y: 300 }, { x: 480, y: 340 }] }],
    [{ minX: 0, minY: 0, maxX: 1600, maxY: 1200 }],
  )
  expect(on_giant!.w).toBeLessThan(600)
  expect(on_giant!.h).toBeLessThan(600)
  expect(on_giant!.minX).toBeLessThan(400)
  expect(on_giant!.maxX).toBeGreaterThan(480)
})

test('ghost_ink_svg draws halo, evergreen stroke, and numbered badge per commented stroke', () => {
  expect(
    ghost_ink_svg(
      [{ index: 0, comment: { ids: ['shape:a'], text: 'Typed only' }, strokes: [] }],
      1,
    ),
  ).toBe('')

  const svg = ghost_ink_svg(
    [
      {
        index: 0,
        comment: { ids: ['shape:a', 'shape:b'], text: 'Move here', ordered: true },
        strokes: [{ points: [{ x: 10, y: 20 }, { x: 90, y: 40 }] }],
      },
      {
        index: 2,
        comment: { ids: ['shape:c'], text: 'Fix dot' },
        strokes: [{ points: [{ x: 200, y: 150 }] }],
      },
    ],
    1,
  )
  expect(svg).toContain('class="comment-ghost-ink"')
  expect(svg).toContain('M10.0 20.0L90.0 40.0')
  expect(svg).toContain('M200.0 150.0L200.0 150.0')
  expect(svg).toContain('#2f5d46')
  expect(svg).toContain('>1</text>')
  expect(svg).toContain('>3</text>')
})

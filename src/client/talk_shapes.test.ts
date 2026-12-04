import { expect, test } from 'bun:test'
import { Box, Vec } from 'tldraw'
import { number_spot, type Outline } from './talk_shapes'

function stroke(at: [number, number][], width = 2): Outline {
  const points = at.map(([x, y]) => new Vec(x, y))
  return { id: 'shape:a', points, closed: false, width, box: Box.FromPoints(points) }
}

const from_start = (at: { x: number; y: number }) => Math.hypot(at.x, at.y)

// How near the middle of a number comes to a line, looked at closely.
function nearest(at: { x: number; y: number }, { points }: Outline): number {
  let least = Infinity

  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]!
    const to = points[index]!

    for (let part = 0; part <= 1; part += 0.01) {
      const x = from.x + (to.x - from.x) * part
      const y = from.y + (to.y - from.y) * part
      least = Math.min(least, Math.hypot(at.x - x, at.y - y))
    }
  }

  return least
}

// 11 is the number's own half: nearer than that and it would lie on the ink.
test('a number rests beside the start of a stroke and never on it, whichever way it goes', () => {
  for (let turn = 0; turn < 16; turn += 1) {
    const angle = (turn * Math.PI) / 8

    for (const width of [2, 16]) {
      const line = stroke([[0, 0], [400 * Math.cos(angle), 400 * Math.sin(angle)]], width)
      const at = number_spot(line, [line], 15)
      expect(from_start(at)).toBeCloseTo(15 + width / 2)
      expect(nearest(at, line) - width / 2).toBeGreaterThan(11)
    }
  }
})

test('it rests above on the left where that is free, and moves round other strokes', () => {
  const line = stroke([[0, 0], [100, 60]])
  const far = stroke([[400, 400], [500, 400]])
  const free = number_spot(line, [line, far], 15)
  expect(free.x).toBeLessThan(0)
  expect(free.y).toBeLessThan(0)

  // Another stroke passes there: the number goes to a side that is clear of both.
  const other = stroke([[-60, 40], [40, -60]])
  const moved = number_spot(line, [line, other], 15)
  expect(nearest(moved, line)).toBeGreaterThan(11)
  expect(nearest(moved, other)).toBeGreaterThan(11)
})

test('with ink on every side it takes the clearest, and a dot is a stroke too', () => {
  const dot = stroke([[0, 0]])
  const round = stroke([[0, -9], [9, 0], [0, 9], [-9, 0], [0, -9]])
  expect(from_start(number_spot(dot, [round, dot], 15))).toBeCloseTo(16)
})

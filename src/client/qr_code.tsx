// A QR code as the board draws it, from its modules: rows of '1' and '0'.

import { assert } from '../shared/assert'

// One path for all dark modules. Crisp edges keep the squares exact, which scanners need.
// The code is drawn soft: each module a rounded dot, each of the three finders a rounded ring
// round a rounded eye. Dots stay on the grid and fill most of their cell, so it still scans.
const qr_quiet = 4
const qr_finder = 7

export function QrCode({ modules }: { modules: readonly string[] }) {
  const count = modules.length
  const size = count + qr_quiet * 2
  assert(count >= 21, 'a QR code is at least twenty-one modules wide')
  assert(modules.every((row) => row.length === count), 'a QR code is square')
  const finders = [
    [0, 0],
    [count - qr_finder, 0],
    [0, count - qr_finder],
  ] as const
  const in_finder = (x: number, y: number) =>
    finders.some(([fx, fy]) => x >= fx && x < fx + qr_finder && y >= fy && y < fy + qr_finder)
  let dots = ''
  modules.forEach((row, y) => {
    for (let x = 0; x < count; x += 1) {
      if (row[x] === '1' && !in_finder(x, y)) dots += qr_dot(x + qr_quiet, y + qr_quiet)
    }
  })
  return (
    <svg className="guide__code" viewBox={`0 0 ${size} ${size}`} role="img">
      <title>QR code for the draw page</title>
      <path d={dots} fill="currentColor" />
      {finders.map(([x, y]) => (
        <g key={`${x} ${y}`} transform={`translate(${x + qr_quiet} ${y + qr_quiet})`}>
          <rect x={0.5} y={0.5} width={6} height={6} rx={1.7} {...qr_ring} />
          <rect x={2} y={2} width={3} height={3} rx={0.9} fill="currentColor" />
        </g>
      ))}
    </svg>
  )
}

const qr_ring = { fill: 'none', stroke: 'currentColor', strokeWidth: 1 } as const

// One module: a square of 0.92 with corners rounded by 0.3, in the middle of its cell.
function qr_dot(x: number, y: number): string {
  const [inset, r] = [0.04, 0.3]
  const side = 1 - inset * 2 - r * 2
  assert(side > 0, 'a dot has straight sides between its corners')
  assert(x >= qr_quiet && y >= qr_quiet, 'a dot lies inside the quiet zone')
  const arc = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`
  const [top, right] = [`h${side}${arc(r, r)}`, `v${side}${arc(-r, r)}`]
  const [bottom, left] = [`h${-side}${arc(-r, -r)}`, `v${-side}${arc(r, -r)}`]
  return `M${x + inset + r} ${y + inset}${top}${right}${bottom}${left}z`
}

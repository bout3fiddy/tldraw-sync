// The plant that stands beside a board while an agent is at work there. A sprig comes up and opens
// its leaves once, one after another, and then sways; where answers wait to be read it grows round
// their count instead, as a wreath. When the work is done it goes back the way it came, quickly.
// Drawn whole here and moved only by `rail_plant.css`, so a reader who asked for stillness sees it
// grown. Both are drawn in a square of 32, a sprig from its foot and a wreath round the middle.

import './rail_plant.css'
import type { CSSProperties } from 'react'
import { assert } from '../shared/assert'

export type Plant = 'sprig' | 'wreath'

// How long it takes to go, with what comes in its place: `rail_plant.css` has the same time.
export const plant_goes_ms = 650

// Where on the plant a leaf is, how it leans from upright in degrees, its length and half width,
// and when it opens, in parts of the time the whole takes to grow.
type LeafProps = {
  place: string
  lean: number
  long: number
  wide: number
  opens: number
  takes: number
}

// Two halves, one in the light and one in the shade. A shut leaf lies along its stem.
function Leaf({ place, lean, long, wide, opens, takes }: LeafProps) {
  const timing = { '--opens': opens, '--takes': takes, '--shut': `${-0.65 * lean}deg` }
  return (
    <g transform={`${place} rotate(${lean})`}>
      <g className="rail__leaf" style={timing as CSSProperties}>
        <path className="rail__leaf-light" d={`${half(-1, long, wide)}${half(1, long, wide)}`} />
        <path className="rail__leaf-shade" d={half(lean < 0 ? -1 : 1, long, wide)} />
      </g>
    </g>
  )
}

function half(side: -1 | 1, long: number, wide: number): string {
  const [near, far] = [side * wide * 1.02, side * wide * 0.78].map((x) => x.toFixed(2))
  const [low, high] = [long * 0.16, long * 0.7].map((y) => (-y).toFixed(2))
  return `M0 0C${near} ${low} ${far} ${high} 0 ${-long}Z`
}

const sprig_leaves: readonly LeafProps[] = [
  { place: 'translate(14.6 25.4)', lean: -66, long: 12, wide: 4.4, opens: 0.18, takes: 0.32 },
  { place: 'translate(15.3 22)', lean: 62, long: 12.4, wide: 4.5, opens: 0.34, takes: 0.32 },
  { place: 'translate(16.3 17.8)', lean: -54, long: 10.6, wide: 3.9, opens: 0.52, takes: 0.32 },
  { place: 'translate(16.7 14.5)', lean: 52, long: 9.6, wide: 3.6, opens: 0.68, takes: 0.32 },
]

const wreath_turn = 318
const wreath_leaves_count = 8

// The wreath's stem slows as it goes round, and a leaf opens when the stem has come to it.
const wreath_leaves = Array.from({ length: wreath_leaves_count }, (_, index): LeafProps => {
  const turned = (index + 0.55) / wreath_leaves_count
  assert(turned > 0 && turned < 1, 'a leaf is on the stem')
  const size = 1 - 0.22 * (index / wreath_leaves_count)
  const place = `rotate(${(150 + wreath_turn * turned).toFixed(1)} 16 16) translate(16 6)`
  const opens = Number((0.95 * (1 - Math.cbrt(1 - turned))).toFixed(2))
  return { place, lean: 38, long: 7.2 * size, wide: 2.95 * size, opens, takes: 0.3 }
})

function Bud({ long, wide }: { long: number; wide: number }) {
  return (
    <g className="rail__bud">
      <path className="rail__bud-light" d={`${half(-1, long, wide)}${half(1, long, wide)}`} />
      <path className="rail__bud-shade" d={half(-1, long, wide)} />
    </g>
  )
}

export function RailPlant({ plant, going }: { plant: Plant; going: boolean }) {
  const leaves = plant === 'sprig' ? sprig_leaves : wreath_leaves
  return (
    <svg className="rail__plant" data-plant={plant} data-going={going} viewBox="0 0 32 32">
      {plant === 'sprig' ? (
        <path
          className="rail__stem"
          d="M14.6 30.6C13.2 23.5 18.2 18.5 16.2 10.4"
          pathLength={1}
          strokeWidth={1.9}
        />
      ) : (
        <circle
          className="rail__stem"
          cx={16}
          cy={16}
          r={10}
          pathLength={360 / wreath_turn}
          strokeWidth={1.4}
          transform="rotate(60 16 16)"
        />
      )}
      {leaves.map((leaf) => (
        <Leaf key={leaf.place} {...leaf} />
      ))}
      {plant === 'sprig' ? <Bud long={9.4} wide={3.5} /> : <Bud long={6} wide={2.2} />}
    </svg>
  )
}

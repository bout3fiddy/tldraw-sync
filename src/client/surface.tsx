// Both screens show the same native scene; only visibility and camera are local.
import { useMemo, type ReactNode } from 'react'
import { Tldraw, type Editor, type TLComponents, type TLGridProps, type TLStore } from 'tldraw'
import { assert } from '../shared/assert'
import { asset_urls, components_quiet } from './board_store'
import type { NativeViewChoice } from './native_view_choice'

type SurfaceProps = {
  store: TLStore
  onMount: (editor: Editor) => void | (() => void)
  visibility: NativeViewChoice['visibility']
  children?: ReactNode
}

export function Surface({ store, onMount, visibility, children }: SurfaceProps) {
  return (
    <section className="surface" aria-label="Canvas">
      <Tldraw
        store={store}
        hideUi
        assetUrls={asset_urls}
        components={surface_components}
        onMount={onMount}
        getShapeVisibility={visibility}
      >
        {children}
      </Tldraw>
    </section>
  )
}

// Double or halve the dot spacing with zoom so the grid never becomes dense.
const dot_spacing_units = 24
const dot_gap_px_min = 24
const dot_gap_px_max = 48
const dot_radius_px = 1.15
const dot_steps_max = 64

let dot_grids_count = 0

export function dot_gap_px(zoom: number): number {
  assert(zoom > 0 && Number.isFinite(zoom), 'a zoom is positive')
  let gap = dot_spacing_units * zoom

  for (let step = 0; step < dot_steps_max && gap < dot_gap_px_min; step += 1) gap *= 2

  for (let step = 0; step < dot_steps_max && gap >= dot_gap_px_max; step += 1) gap /= 2

  return gap
}

function DotGrid({ x, y, z }: TLGridProps) {
  const id = useMemo(() => `surface-dots-${(dot_grids_count += 1)}`, [])
  const gap = dot_gap_px(z)
  const offset = (value: number) => ((((value * z) % gap) + gap) % gap) - gap / 2
  return (
    <svg className="tl-grid surface__dots" aria-hidden="true">
      <defs>
        <pattern
          id={id}
          width={gap}
          height={gap}
          x={offset(x)}
          y={offset(y)}
          patternUnits="userSpaceOnUse"
        >
          <circle className="surface__dot" cx={gap / 2} cy={gap / 2} r={dot_radius_px} />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  )
}

const surface_components: TLComponents = { ...components_quiet, Grid: DotGrid }

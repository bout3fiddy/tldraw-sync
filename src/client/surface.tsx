// Both screens show the same native scene; only visibility and camera are local.
import { useMemo, type ReactNode } from 'react'
import { Tldraw, type Editor, type TLComponents, type TLGridProps, type TLStore } from 'tldraw'
import { dot_gap_px, dot_radius_px } from './dot_grid'
import { asset_urls, components_quiet } from './board_store'
import type { NativeViewChoice } from './native_view_choice'

type SurfaceProps = {
  store: TLStore
  initial_tool?: 'hand' | 'select'
  onMount: (editor: Editor) => void | (() => void)
  visibility: NativeViewChoice['visibility']
  tools?: React.ComponentProps<typeof Tldraw>['tools']
  children?: ReactNode
}

export function Surface({
  store,
  initial_tool = 'select',
  onMount,
  visibility,
  tools,
  children,
}: SurfaceProps) {
  return (
    <section className="surface" aria-label="Canvas">
      <Tldraw
        store={store}
        initialState={initial_tool}
        hideUi
        assetUrls={asset_urls}
        components={surface_components}
        tools={tools}
        onMount={onMount}
        getShapeVisibility={visibility}
      >
        {children}
      </Tldraw>
    </section>
  )
}

let dot_grids_count = 0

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

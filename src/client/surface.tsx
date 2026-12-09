// Both screens show the same native scene; only visibility and camera are local.
import { cloneElement, useCallback, useMemo, type MouseEvent, type ReactNode } from 'react'
import {
  defaultShapeUtils,
  DrawShapeUtil,
  ShapeUtil,
  Tldraw,
  useValue,
  type Editor,
  type TLComponents,
  type TLGridProps,
  type TLAnyShapeUtilConstructor,
  type TLDrawShape,
  type TLShape,
  type TLStore,
} from 'tldraw'
import { SurfaceText } from './board_block'
import { CardGeoShapeUtil } from './card_geo'
import { BoardVideoShapeUtil, video_taps_install } from './canvas_video'
import { block_scroll_install } from './block_scroll'
import { dot_gap_px, grid_tile } from './dot_grid'
import { asset_urls, board_loading, components_quiet, overlays_quiet } from './board_store'
import type { NativeViewChoice } from './native_view_choice'
import { pose_holds } from './script_poses'

type SurfaceProps = {
  store: TLStore
  initial_tool?: 'hand' | 'select' | 'draw'
  onMount: (editor: Editor) => void | (() => void)
  visibility: NativeViewChoice['visibility']
  tools?: React.ComponentProps<typeof Tldraw>['tools']
  children?: ReactNode
}

// The key the board's keeper holds, bound into the page by the Mac. Absent, the canvas draws
// wherever the page is not https.
const canvas_license =
  typeof document === 'undefined' ? undefined : document.documentElement.dataset.canvasLicense

export function Surface({
  store,
  initial_tool = 'select',
  onMount,
  visibility,
  tools,
  children,
}: SurfaceProps) {
  // Busy while views the board is not showing are still on their way in.
  // A long block scrolls on both screens, so its listeners are the surface's own.
  const mount = useCallback(
    (editor: Editor) => {
      const stop_scroll = block_scroll_install(editor)
      const stop_videos = video_taps_install(editor)
      const stop = onMount(editor)
      return () => {
        stop?.()
        stop_videos()
        stop_scroll()
      }
    },
    [onMount],
  )
  const busy = useValue('board arriving', () => board_loading(store)?.whole.get() === false, [
    store,
  ])
  return (
    <section className="surface" aria-label="Canvas" aria-busy={busy} onContextMenu={menu_refuse}>
      <Tldraw
        store={store}
        licenseKey={canvas_license}
        shapeUtils={surface_shapes}
        overlayUtils={overlays_quiet}
        initialState={initial_tool}
        hideUi
        assetUrls={asset_urls}
        components={surface_components}
        tools={tools}
        onMount={mount}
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
  const { size, minor, major } = grid_tile(dot_gap_px(z))
  const offset = (value: number) => (((value * z) % size) + size) % size
  return (
    <svg className="tl-grid surface__dots" aria-hidden="true">
      <defs>
        <pattern
          id={id}
          width={size}
          height={size}
          x={offset(x)}
          y={offset(y)}
          patternUnits="userSpaceOnUse"
        >
          <path className="surface__line" d={minor} />
          <path className="surface__line surface__line--major" d={major} />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  )
}

// A growing pen path can extend far outside its first-point wrapper. Painting successive
// partial bounds into the sheet's tiles can damage ink underneath, visible after Undo. Give
// only the unfinished pen record its own compositing hint; release it on split or pen-up.
class SurfaceDraw extends DrawShapeUtil {
  override component(shape: TLDrawShape) {
    const svg = super.component(shape)

    if (!shape.props.isPen || shape.props.isComplete) return svg

    return cloneElement(svg, { style: writing_layer })
  }
}

const writing_layer = { willChange: 'transform' }
// The pinned SDK decides what is off screen by measuring every shape on the page, and a text
// shape is measured by laying its words out in the document. A shape this view hides is never
// drawn, hit or selected, so it is left out of that question unmeasured: a board opens, and a
// tab changes, at the cost of what it shows, not of everything it holds. A shape a script shows
// elsewhere than the drawing has it is painted wherever its own place is.
// The pen page starts on its pen for the same reason: the selection tool, entered, asks what
// lies under the pointer, and that question is answered by measuring the whole page.
function unmeasured_while_hidden<Util extends TLAnyShapeUtilConstructor>(Base: Util): Util {
  const Stock = Base as unknown as typeof ShapeUtil<TLShape>

  // @ts-expect-error A default shape util is concrete; only its declared type is abstract.
  class Shown extends Stock {
    override canCull(shape: TLShape) {
      const { editor } = this
      return !editor.isShapeHidden(shape) && !pose_holds(editor, shape.id) && super.canCull(shape)
    }
  }

  return Shown as unknown as Util
}

const surface_own: TLAnyShapeUtilConstructor[] = [
  SurfaceDraw,
  SurfaceText,
  CardGeoShapeUtil,
  BoardVideoShapeUtil,
]
const stock_shapes = defaultShapeUtils.filter(
  (util) => !surface_own.some((own) => own.type === util.type),
)
const surface_shapes = [...stock_shapes, ...surface_own].map(unmeasured_while_hidden)

// tldraw wraps its canvas in a context menu even with its interface hidden, and a touch held
// still opens it: a resting or lingering finger put a menu over the drawing. The board has no
// use for one, so the canvas is mounted bare, and the browser's own menu is refused there too.
const surface_components: TLComponents = {
  ...components_quiet,
  Grid: DotGrid,
  ContextMenu: null,
}

function menu_refuse(event: MouseEvent<HTMLElement>): void {
  event.preventDefault()
}

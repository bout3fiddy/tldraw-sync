// A board opened from a file, with no Mac (`demo_board.ts`): the iPad's own page without the
// board behind it. The Pencil draws, a finger or the mouse plays the drawing's scripts, and
// nothing drawn or moved is kept: a reload opens the file as it was. The wheel and a pinch move
// and zoom the board, as on the board itself, framed or not.

import './demo_page.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  createTLStore,
  defaultBindingUtils,
  defaultShapeUtils,
  DefaultSizeStyle,
  loadSnapshot,
  type Editor,
  type TLStore,
} from 'tldraw'
import { assert } from '../shared/assert'
import { BoardScripts } from './board_scripts'
import { demo_assets, demo_board_fetch, demo_folder, type DemoBoard } from './demo_board'
import { native_ink_scope_install } from './native_ink_scope'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { Notice } from './notice'
import { pencil_contact_install } from './pencil_contact'
import { pencil_tools } from './pencil_selection'
import { PlaceWash } from './place_go'
import { removal_repaint_install } from './removal_repaint'
import { ScriptsLayer } from './scripts_layer'
import { Surface } from './surface'
import { pen_ink_set } from './tool_strip'
import { view_render_expect, view_render_install } from './view_render_batches'

// Room left around the drawing when it is fitted to the page: 40 px on the iPad's 1180, and as
// much of a narrower page, so a board shown smaller looks as the iPad shows it.
const fit_margin_px = 40
const fit_margin_width_px = 1180

export function DemoPage({ name }: { name: string }) {
  const [opened, opened_set] = useState<TLStore | 'failed' | null>(null)
  useEffect(() => {
    let current = true
    const open = (board: DemoBoard | null) => {
      if (current) opened_set((board && demo_store(board)) ?? 'failed')
    }
    demo_board_fetch(name, window.location.href).then(open, () => open(null))
    return () => {
      current = false
    }
  }, [name])

  if (opened === null) return <Notice text="Opening the board" />

  if (opened === 'failed') return <Notice text="This board could not be opened." />

  return <DemoBoardView name={name} store={opened} />
}

// The drawing in a store of its own, or null when tldraw refuses a record of it.
function demo_store(board: DemoBoard): TLStore | null {
  const folder = demo_folder(board.name, window.location.href)
  const store = createTLStore({
    shapeUtils: defaultShapeUtils,
    bindingUtils: defaultBindingUtils,
    assets: demo_assets(folder),
  })

  try {
    loadSnapshot(store, board.snapshot)
  } catch {
    return null
  }

  assert(store.allRecords().length > 0, 'an opened board holds its drawing')
  return store
}

function DemoBoardView({ name, store }: { name: string; store: TLStore }) {
  const views = useMemo(() => new NativeViewChoice(), [store])

  // Started scripts are this page's alone, and forgotten when it goes.
  const scripts = useMemo(() => new BoardScripts(name, 'draw', views, () => null), [name, views])
  const mount = useCallback((editor: Editor) => demo_mount(editor, views), [views])
  view_render_expect(store, views)
  return (
    <main className="board board--demo">
      <Surface
        store={store}
        initial_tool="draw"
        onMount={mount}
        visibility={scripts.visibility}
        tools={pencil_tools}
      >
        <NativeViews choice={views} />
        <PlaceWash />
        <ScriptsLayer store={scripts} />
      </Surface>
    </main>
  )
}

function demo_mount(editor: Editor, views: NativeViewChoice): () => void {
  editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
  pen_ink_set(editor)
  editor.setCurrentTool('draw')
  editor.setStyleForNextShapes(DefaultSizeStyle, 's')

  // Ink is the Pencil's alone: a finger or the mouse is for the drawing's own controls.
  editor.updateInstanceState({ isGridMode: true, isPenMode: true })
  const stops = [
    pencil_contact_install(editor),
    view_render_install(editor, views),
    native_ink_scope_install(editor, views),
    removal_repaint_install(editor),
    framed_install(),
    demo_fit_follow(editor),
  ]
  framed_tell({ kind: 'ready' })
  return () => {
    for (const stop of stops.reverse()) stop()
  }
}

// The drawing is fitted to the page, and fitted again as the page changes size until the board
// is moved: a landing page lays a framed board out at the size it shows it, which a turned phone
// or a resized window changes.
function demo_fit_follow(editor: Editor): () => void {
  let fitted = demo_fit(editor)
  const resize = () => {
    const camera = editor.getCamera()
    const kept =
      fitted !== null && camera.x === fitted.x && camera.y === fitted.y && camera.z === fitted.z
    if (kept) fitted = demo_fit(editor)
  }
  window.addEventListener('resize', resize)
  return () => window.removeEventListener('resize', resize)
}

// The whole drawing, as large as the page holds it, and the camera that shows it so.
function demo_fit(editor: Editor): { x: number; y: number; z: number } | null {
  const box = editor.getCurrentPageBounds()

  if (box === undefined) return null

  editor.updateViewportScreenBounds(editor.getContainer())
  const view = editor.getViewportScreenBounds()
  const margin = fit_margin_px * Math.min(1, view.w / fit_margin_width_px)
  const zoom = Math.min(
    (view.w - 2 * margin) / Math.max(1, box.w),
    (view.h - 2 * margin) / Math.max(1, box.h),
  )

  if (!(zoom > 0)) return null

  const x = -box.x + (view.w / zoom - box.w) / 2
  const y = -box.y + (view.h / zoom - box.h) / 2
  editor.setCamera({ x, y, z: zoom }, { immediate: true, force: true })
  return { ...editor.getCamera() }
}

const framed = () => window.parent !== window

// What the page around a framed board is told. It holds nothing of the board.
function framed_tell(message: { kind: string } & Record<string, number | string>): void {
  if (framed()) window.parent.postMessage({ source: 'tldraw-sync.demo', ...message }, '*')
}

// Framed, Escape is the page's too: it may be holding the board open.
function framed_install(): () => void {
  if (!framed()) return () => {}

  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') framed_tell({ kind: 'escape' })
  }
  window.addEventListener('keydown', key)
  return () => window.removeEventListener('keydown', key)
}

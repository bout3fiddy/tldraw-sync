// A board opened from a file, with no Mac (`demo_board.ts`): the iPad's own page without the
// board behind it. The Pencil draws, a finger or the mouse plays the drawing's scripts, and
// nothing drawn or moved is kept: a reload opens the file as it was. Framed in another page, the
// board is a part of that page, and scrolling is the page's.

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

// Room left around the drawing when it is first fitted to the page.
const fit_margin_px = 40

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
  ]
  demo_fit(editor)
  framed_tell({ kind: 'ready' })
  return () => {
    for (const stop of stops.reverse()) stop()
  }
}

// The whole drawing, as large as the page holds it.
function demo_fit(editor: Editor): void {
  const box = editor.getCurrentPageBounds()

  if (box === undefined) return

  editor.updateViewportScreenBounds(editor.getContainer())
  const view = editor.getViewportScreenBounds()
  const zoom = Math.min(
    (view.w - 2 * fit_margin_px) / Math.max(1, box.w),
    (view.h - 2 * fit_margin_px) / Math.max(1, box.h),
  )

  if (!(zoom > 0)) return

  const x = -box.x + (view.w / zoom - box.w) / 2
  const y = -box.y + (view.h / zoom - box.h) / 2
  editor.setCamera({ x, y, z: zoom }, { immediate: true, force: true })
}

const framed = () => window.parent !== window

// What the page around a framed board is told. It holds nothing of the board.
function framed_tell(message: { kind: string } & Record<string, number | string>): void {
  if (framed()) window.parent.postMessage({ source: 'tldraw-sync.demo', ...message }, '*')
}

// Framed, a wheel scrolls the page around the board, never the board, and a pinch zooms
// neither. Escape is the page's too: it may be holding the board open.
function framed_install(): () => void {
  if (!framed()) return () => {}

  const wheel = (event: WheelEvent) => {
    event.preventDefault()
    event.stopPropagation()

    if (event.ctrlKey) return

    framed_tell({ kind: 'wheel', dx: event.deltaX, dy: event.deltaY, mode: event.deltaMode })
  }
  const gesture = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') framed_tell({ kind: 'escape' })
  }
  const gestures = ['gesturestart', 'gesturechange', 'gestureend']
  window.addEventListener('wheel', wheel, { capture: true, passive: false })
  for (const name of gestures) window.addEventListener(name, gesture, { capture: true })
  window.addEventListener('keydown', key)
  return () => {
    window.removeEventListener('wheel', wheel, { capture: true })
    for (const name of gestures) window.removeEventListener(name, gesture, { capture: true })
    window.removeEventListener('keydown', key)
  }
}

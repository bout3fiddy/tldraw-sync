// A finger or a Pencil: which one the tools take. On a touch screen that has never seen a
// Pencil, the finger is the pen: with the pen or the eraser held it draws or erases, and with
// nothing held it uses the board (`finger_board.ts`). The first Pencil to touch the board makes
// the Pencil the pen from then on, as tldraw does on its own, and the device remembers it: the
// Pencil writes, and fingers move the board, run its drawings and rest without leaving marks.
// Two fingers move and zoom the board either way.

import type { Editor } from 'tldraw'

const pencil_key = 'tldraw-sync.pencil'
const told_key = 'tldraw-sync.finger-told'

export const finger_told = 'Draw with one finger. Two fingers move the board.'

export const touch_screen = () => navigator.maxTouchPoints > 0

function kept(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null
  } catch {
    return false
  }
}

function keep(key: string): void {
  try {
    localStorage.setItem(key, 'yes')
  } catch {
    // Not kept: the next visit learns it again.
  }
}

// Whether this device has had a Pencil on its board. A browser that keeps nothing has not.
export const pencil_seen = () => kept(pencil_key)

// A finger takes the tools: a touch screen whose board has not met a Pencil.
export const finger_is_pen = (editor: Editor) =>
  touch_screen() && !editor.getInstanceState().isPenMode

// A finger that holds nothing, where it is the pen: it moves the board, holds to choose or move
// shapes, and runs the board's drawings.
export const finger_uses_board = (editor: Editor) =>
  finger_is_pen(editor) && editor.getCurrentToolId() === 'select'

// A finger holding the pen, eraser, or comment lasso, where it is the pen: it draws, erases,
// or gestures, and nothing else on the board takes it.
export const finger_holds_tool = (editor: Editor) =>
  finger_is_pen(editor) && ['draw', 'eraser', 'comment_lasso'].includes(editor.getCurrentToolId())

// Whether a contact is free for the drawing's own controls, as a tap or a drag on them: the
// Mac's hand, a finger while the Pencil holds the tools, or a finger holding nothing where it is
// the pen.
export function contact_for_drawings(editor: Editor, type: string): boolean {
  if (editor.getCurrentToolId() === 'hand') return true

  if (type === 'pen') return false

  return editor.getInstanceState().isPenMode || (type === 'touch' && finger_uses_board(editor))
}

// The first Pencil to touch the page makes it the pen, now and on every later visit, as tldraw
// does for a Pencil it hears itself. The first finger to draw is told once how the board goes.
export function pencil_watch_install(editor: Editor, notice_show: (text: string) => void) {
  const down = (event: PointerEvent) => {
    if (!touch_screen()) return

    if (event.pointerType === 'pen') return pencil_met(editor)

    if (event.pointerType !== 'touch' || !finger_holds_tool(editor) || kept(told_key)) return

    const canvas = event.target instanceof Element && event.target.closest('.tl-canvas')

    if (!canvas || !editor.getContainer().contains(canvas)) return

    keep(told_key)
    notice_show(finger_told)
  }

  window.addEventListener('pointerdown', down, true)
  return () => window.removeEventListener('pointerdown', down, true)
}

function pencil_met(editor: Editor) {
  keep(pencil_key)

  if (editor.getInstanceState().isPenMode) return

  editor.updateInstanceState({ isPenMode: true })
  editor.interrupt()
}

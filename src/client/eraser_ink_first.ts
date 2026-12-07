// The eraser takes ink first. A rub that catches any ink takes only the ink; a picture, a block of
// code or a program under a scribble stays. A rub that catches no ink takes all it touched, as
// ever, at the lift, and Undo brings it back.
//
// The eraser marks what it will take as the page's erasing shapes, at the press and at every
// move, and fades what is marked. Only ink is ever marked while the rub goes on: what else it
// touches is held aside, so it never fades, nor fades and comes back as the rub reaches ink.
// At the lift, a rub with no ink marked has what it held marked instead, and the eraser takes it.

import type { Editor, TLShapeId } from 'tldraw'

const ink_types: ReadonlySet<string> = new Set(['draw', 'highlight'])

// Ink: a pen or highlighter stroke, or a group made only of them. A program is never ink, even
// one drawn in strokes.
function ink(editor: Editor, id: TLShapeId): boolean {
  let strokes = 0

  for (const each of editor.getShapeAndDescendantIds([id])) {
    const shape = editor.getShape(each)

    if (shape === undefined || 'script' in shape.meta) return false

    if (shape.type === 'group') continue

    if (!ink_types.has(shape.type)) return false

    strokes += 1
  }

  return strokes > 0
}

// What the rub under way touched that is not ink, and whether the lift is marking it.
type Rub = { held: Set<TLShapeId>; lifting: boolean }

const rubs = new WeakMap<Editor, Rub>()

export function eraser_ink_first_install(editor: Editor): () => void {
  const rub: Rub = { held: new Set(), lifting: false }
  rubs.set(editor, rub)
  const stop = editor.sideEffects.registerBeforeChangeHandler(
    'instance_page_state',
    (prev, next) => {
      const marked = next.erasingShapeIds

      if (rub.lifting || marked === prev.erasingShapeIds || marked.length === 0) return next

      const inked = marked.filter((id) => ink(editor, id))

      if (inked.length === marked.length) return next

      for (const id of marked) if (!inked.includes(id)) rub.held.add(id)

      return { ...next, erasingShapeIds: inked }
    },
  )
  return () => {
    stop()
    rubs.delete(editor)
  }
}

// A press from rest starts a rub with nothing held.
export function eraser_rub_start(editor: Editor) {
  rubs.get(editor)?.held.clear()
}

// Before the eraser takes what is marked at the lift: a rub that marked no ink marks all it held.
export function eraser_rub_lift(editor: Editor) {
  const rub = rubs.get(editor)

  if (rub === undefined) return

  const held = [...rub.held].filter((id) => editor.getShape(id) !== undefined)
  rub.held.clear()

  if (held.length === 0 || editor.getErasingShapeIds().length > 0) return

  rub.lifting = true

  try {
    editor.setErasingShapes(held)
  } finally {
    rub.lifting = false
  }
}

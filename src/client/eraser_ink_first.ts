// The eraser takes ink first. A rub that catches any ink takes only the ink, and lets go at once
// of everything else it touched, so a picture, a block of code or a program under a scribble
// stays bright while it is rubbed and stays when the rub ends: what fades is exactly what goes.
// A rub that catches no ink takes all it touched, as ever, and Undo brings it back.
//
// The eraser marks what it will take as the page's erasing shapes, at the press and at every
// move, and takes them at the lift. The rule is kept on that one list.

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

export function eraser_ink_first_install(editor: Editor): () => void {
  return editor.sideEffects.registerBeforeChangeHandler('instance_page_state', (prev, next) => {
    const marked = next.erasingShapeIds

    if (marked === prev.erasingShapeIds || marked.length < 2) return next

    const inked = marked.filter((id) => ink(editor, id))

    if (inked.length === 0 || inked.length === marked.length) return next

    return { ...next, erasingShapeIds: inked }
  })
}

// A screen shows one page of a board at a time. What it draws over shapes, a mark, a comment, a
// place washed, belongs to that page only: a shape on another page is not on this screen.

import type { Editor, TLPageId, TLShape, TLShapeId } from 'tldraw'

export function in_front(editor: Editor, shape: TLShape): boolean {
  return editor.getAncestorPageId(shape) === editor.getCurrentPageId()
}

// The one page all these shapes lie on, or null when they lie on none or on several.
export function shapes_page(editor: Editor, ids: readonly string[]): TLPageId | null {
  let page: TLPageId | null = null

  for (const id of ids) {
    const shape = editor.getShape(id as TLShapeId)
    const own = shape === undefined ? undefined : editor.getAncestorPageId(shape)

    if (own === undefined || (page !== null && own !== page)) return null

    page = own
  }

  return page
}

// The page a request names: this screen's, on a board of several pages, so the agent works
// where the person is. A board of one page needs no name for it.
export function request_page(editor: Editor | null): TLPageId | undefined {
  if (editor === null || editor.getPages().length < 2) return undefined

  return editor.getCurrentPageId()
}

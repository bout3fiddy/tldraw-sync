import { useLayoutEffect, useState } from 'react'
import type { Atom, Editor, TLPageId } from 'tldraw'
import { follow_page_turned } from './follow_bindings'
import { after_paint } from './after_paint'
import { drawing_fit } from './tool_strip'

// Show on canvas fits the answer's page once the chat has given it the whole screen.
// A missing page (an old answer or a deleted drawing) leaves this screen on its own page.
export function use_canvas_open(
  session: string,
  editor: Editor | null,
  chat_open: boolean,
  set_open: (open: boolean) => void,
  following?: Atom<boolean>,
) {
  const [pending, set_pending] = useState<{ page?: string } | null>(null)
  useLayoutEffect(() => {
    if (!pending || chat_open || !editor) return

    // On a phone the sheet's resize observer adjusts the camera as the chat closes.
    // Let it finish before turning the page so it cannot interrupt the fit.
    return after_paint(() => {
      set_pending(null)
      const page = pending.page as TLPageId | undefined
      if (page && editor.getPage(page)) {
        following?.set(false)
        if (page !== editor.getCurrentPageId()) {
          editor.setCurrentPage(page)
          follow_page_turned(session, editor)
        }
      }
      drawing_fit(editor)
    })
  }, [pending, chat_open, editor, following, session])

  return (page?: string) => {
    set_pending({ page })
    set_open(false)
  }
}

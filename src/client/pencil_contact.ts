import { getPointerInfo, setPointerCapture, type Editor, type TLEventInfo } from 'tldraw'

// In 4.2.3 the canvas pinch recognizer pairs pointer IDs, including a Pencil and a resting
// hand. While pinching the editor ignores pen-up, so the draw tool can stay in the old stroke.
// Send drawing pen-downs only to the canvas tool. Finger pairs still reach the pinch recognizer;
// movement, capture release, completion and the “draw start” mark stay with tldraw.
export function pencil_contact_install(editor: Editor): () => void {
  const container = editor.getContainer()
  const down = (event: PointerEvent) => {
    if (event.pointerType !== 'pen' || !event.isPrimary || event.button !== 0) return

    if (editor.getCurrentToolId() !== 'draw' || editor.wasEventAlreadyHandled(event)) return

    const canvas = event.target instanceof Element && event.target.closest('.tl-canvas')

    if (!canvas || !container.contains(canvas)) return

    // A Pencil stroke beside a draft is not a request to move the caret or hide the keyboard.
    if (document.activeElement?.matches('.chat__field')) event.preventDefault()

    event.stopPropagation()

    // A new primary tip cannot continue a previous contact whose release never arrived.
    if (editor.isIn('draw.drawing')) editor.complete()

    setPointerCapture(canvas, event)
    editor.dispatch({
      type: 'pointer',
      target: 'canvas',
      name: 'pointer_down',
      ...getPointerInfo(editor, event),
    })
  }

  container.addEventListener('pointerdown', down, true)
  return () => container.removeEventListener('pointerdown', down, true)
}

// Capture stays on the canvas until lift, even when the tip moves over chat. Finish at the
// last exposed sample. Check SDK samples (including coalesced moves), not event.target.
export function pencil_chat_boundary(editor: Editor, drawer: HTMLElement, board: HTMLElement) {
  let edge_x = 0
  const measure = () => {
    edge_x = board.getBoundingClientRect().right - drawer.offsetWidth
  }
  const before = (event: TLEventInfo) => {
    if (event.type !== 'pointer' || !event.isPen) return

    if (event.name !== 'pointer_move' && event.name !== 'pointer_up') return

    if (event.point.x < edge_x) return

    if (editor.isIn('draw.drawing') || editor.isIn('draw.blank_press')) editor.complete()
  }

  // Rotation, the keyboard, docking the rail or dragging the divider changes the footprint.
  // Do not force a layout read for every sample of a moving Pencil.
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(board)
  observer.observe(drawer)
  editor.on('before-event', before)
  return () => {
    editor.off('before-event', before)
    observer.disconnect()
  }
}

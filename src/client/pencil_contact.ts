import { getPointerInfo, setPointerCapture, type Editor } from 'tldraw'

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

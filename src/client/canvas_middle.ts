// Where the chat rises from the bottom of a narrow screen (`chat_sheet.tsx`), the canvas gives up
// height at its foot, and what was in its middle stays in its middle. tldraw by itself keeps the
// top left, which would leave the drawing under the sheet. A change of width, as to the chat
// beside a wide canvas or a turn of the screen, is left as tldraw makes it, so nothing beside
// that chat moves.

import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { sheet_query } from './chat_sheet'

// The camera's y that keeps the middle of a canvas `was_h` px tall in the middle when it is
// `now_h` px tall, at zoom `z`. tldraw draws a page point at (point + camera) × zoom.
export function camera_y_kept(y: number, was_h: number, now_h: number, z: number): number {
  assert(z > 0, 'a camera has a zoom')
  assert(was_h >= 0 && now_h >= 0, 'a canvas has a height')
  return y + (now_h - was_h) / 2 / z
}

export function canvas_middle_install(editor: Editor): () => void {
  const surface = editor.getContainer().closest<HTMLElement>('.surface')
  assert(surface !== null, 'the editor is on the surface')
  const sheet = window.matchMedia(sheet_query)
  let was = { w: surface.clientWidth, h: surface.clientHeight }
  const observer = new ResizeObserver(() => {
    const now = { w: surface.clientWidth, h: surface.clientHeight }
    const before = was
    was = now

    if (!sheet.matches || now.w !== before.w || now.h === before.h) return

    if (now.h === 0 || before.h === 0) return

    const camera = editor.getCamera()
    const y = camera_y_kept(camera.y, before.h, now.h, camera.z)
    editor.setCamera({ x: camera.x, y, z: camera.z }, { immediate: true })
  })
  observer.observe(surface)
  return () => observer.disconnect()
}

import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Box, useValue, type Editor } from 'tldraw'
import { AssertionError } from '../shared/assert'
import type { CropDraft } from '../shared/chat_crop'
import { capture_crop } from './crop_capture'
import { use_rectangle, type Rect } from './crop_rectangle'
import { Button } from './button'

const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
type Props = { editor: Editor; session: string; finish: (crop?: CropDraft) => void }

// Address only the part of the surface inside the visual viewport. A camera, drawer or keyboard
// change invalidates screen coordinates, including an export still resolving for the old box.
export function CropDialog(props: Props) {
  const { editor } = props
  const surface = editor.getContainer().closest<HTMLElement>('.surface')!
  const bounds = useValue('crop viewport', () => editor.getViewportScreenBounds(), [editor])
  const camera = useValue('crop camera', () => editor.getCamera(), [editor])
  const view = window.visualViewport
  const [, resized] = useState(0)
  useLayoutEffect(() => {
    const change = () => resized((n) => n + 1)
    view?.addEventListener('resize', change)
    view?.addEventListener('scroll', change)
    return () => {
      view?.removeEventListener('resize', change)
      view?.removeEventListener('scroll', change)
    }
  }, [view])
  const x = Math.max(bounds.x, view?.offsetLeft ?? 0)
  const y = Math.max(bounds.y, view?.offsetTop ?? 0)
  const right = Math.min(bounds.maxX, (view?.offsetLeft ?? 0) + (view?.width ?? innerWidth))
  const bottom = Math.min(bounds.maxY, (view?.offsetTop ?? 0) + (view?.height ?? innerHeight))
  const box = new Box(x, y, Math.max(0, right - x), Math.max(0, bottom - y))
  const key = [x, y, box.w, box.h, camera.x, camera.y, camera.z].join(':')
  return createPortal(<Region key={key} {...props} box={box} />, surface)
}

function use_modal() {
  const ref = useRef<HTMLDialogElement>(null)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    const dialog = ref.current!
    dialog.showModal()
    return () => {
      active.current = false
      dialog.close()
    }
  }, [])
  return { ref, active }
}

function Region({ editor, session, finish, box }: Props & { box: Box }) {
  const { ref, active } = use_modal()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const { rect, events } = use_rectangle()
  const confirm = async () => {
    if (!rect || busy) return

    wait(true)
    fail('')

    try {
      const area = new Box(box.x + rect.left, box.y + rect.top, rect.width, rect.height)
      const crop = await capture_crop(editor, session, area)

      if (active.current) finish(crop)
    } catch (e) {
      if (e instanceof AssertionError) throw e

      if (active.current) fail(e instanceof Error ? e.message : 'Could not capture this area.')
    } finally {
      if (active.current) wait(false)
    }
  }
  return (
    <dialog
      className="crop"
      ref={ref}
      aria-label="Crop an area"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      onCancel={(e) => {
        e.preventDefault()
        finish()
      }}
    >
      <div
        className="crop__surface"
        tabIndex={0}
        role="group"
        aria-label="Crop rectangle"
        aria-description="Drag to crop, or use arrow keys to move and Shift plus arrows to resize."
        {...(!busy && events)}
      >
        {rect && <Handles rect={rect} />}
      </div>
      <div className="crop__actions">
        <output>{error || (busy ? 'Preparing image…' : dimensions(rect))}</output>
        <Button kind="quiet" onClick={() => finish()}>
          Cancel
        </Button>
        <Button
          kind="pill"
          disabled={busy || !rect || rect.width < 2 || rect.height < 2}
          onClick={() => void confirm()}
        >
          Attach
        </Button>
      </div>
    </dialog>
  )
}

function dimensions(rect: Rect | null) {
  return rect ? `${rect.width} × ${rect.height}` : 'Drag to crop'
}

function Handles({ rect }: { rect: Rect }) {
  return (
    <div className="crop__rect" style={rect}>
      {handles.map((h) => (
        <span
          key={h}
          data-handle={h}
          style={{
            left: h.includes('w') ? '0%' : h.includes('e') ? '100%' : '50%',
            top: h.includes('n') ? '0%' : h.includes('s') ? '100%' : '50%',
          }}
        />
      ))}
    </div>
  )
}

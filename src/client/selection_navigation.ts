import type { Editor, TLEventInfo, TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'

// tldraw 4.2.3 normally restores the selection from before a pinch interrupted a tool.
// In pen mode the fingers never entered a tool: its saved IDs are from the *last Pencil
// down*. Preserve the current selection on camera-only gestures, without scheduling the
// SDK's second restore on the following tick. Leave genuine tool interruptions alone.
export function selection_navigation_install(editor: Editor) {
  const gesture = editor as unknown as {
    _selectedShapeIdsAtPointerDown: TLShapeId[]
    _didPinch: boolean
  }
  assert(Array.isArray(gesture._selectedShapeIdsAtPointerDown), 'expected pinned pinch snapshot')
  assert(typeof gesture._didPinch === 'boolean', 'expected pinned pinch retry flag')
  let camera_only = false

  const before = (event: TLEventInfo) => {
    if (event.name === 'pinch_start' && !editor.inputs.isPinching) {
      camera_only = editor.getInstanceState().isPenMode && !editor.inputs.isPointing
    }

    if (event.name === 'pinch_end' && camera_only) {
      gesture._selectedShapeIdsAtPointerDown = editor.getSelectedShapeIds()
      gesture._didPinch = false
      camera_only = false
    }
  }
  editor.on('before-event', before)
  return () => editor.off('before-event', before)
}

import { DrawShapeTool, EraserTool, StateNode, type TLPointerEventInfo } from 'tldraw'
import { assert } from '../shared/assert'
import { contacts_listen } from './contacts'
import { eraser_rub_lift, eraser_rub_start } from './eraser_ink_first'

// A selection survives picking the pen or eraser back up. Only a blank Pencil press with
// an existing selection is ambiguous. All other presses take the SDK's ordinary path.
function blank_press(tool: StateNode, info: TLPointerEventInfo) {
  const { editor } = tool

  if (!info.isPen || info.button !== 0) return

  // A fresh tip replaces an unfinished tap without committing ink or dismissing selection.
  if (tool.getCurrent()?.id === BlankPress.id) tool.transition('idle')

  if (info.target !== 'canvas') return

  if (info.shiftKey || info.altKey || info.ctrlKey || info.metaKey) return

  if (!editor.getSelectedShapeIds().length || tool.getCurrent()?.id !== 'idle') return

  const hit = editor.getShapeAtPoint(editor.inputs.currentPagePoint, {
    renderingOnly: true,
    hitInside: true,
    hitFrameInside: true,
    hitLabels: true,
    hitLocked: true,
    margin: editor.options.hitTestMargin / editor.getZoomLevel(),
  })

  if (!hit) tool.transition(BlankPress.id, info)
}

class BlankPress extends StateNode {
  static override id = 'blank_press'
  private down!: TLPointerEventInfo

  private unlisten: (() => void) | null = null

  // A press whose lift never comes is ended by the page's one list of contacts: a cancel, a
  // lost capture, a hidden page, or a new first Pencil contact that proves the lift was lost.
  override onEnter(info: TLPointerEventInfo) {
    this.down = info
    this.release()
    this.unlisten = contacts_listen({
      ended: (ending) => {
        if (ending.contact.id === this.down.pointerId && ending.reason !== 'up') {
          this.parent.transition('idle')
        }
      },
    })
    this.editor.disposables.add(this.release)
  }

  private release = () => {
    this.unlisten?.()
    this.unlisten = null
    this.editor.disposables.delete(this.release)
  }

  override onExit = this.release

  override onPointerUp(info: TLPointerEventInfo) {
    if (info.pointerId !== this.down.pointerId) return

    const dx = info.point.x - this.down.point.x
    const dy = info.point.y - this.down.point.y
    const { coarseDragDistanceSquared, dragDistanceSquared } = this.editor.options
    const coarse = this.editor.getInstanceState().isCoarsePointer

    // Some devices deliver the final displacement only on release.
    if (dx * dx + dy * dy > (coarse ? coarseDragDistanceSquared : dragDistanceSquared)) {
      this.start_tool()
      this.parent.getCurrent()?.onPointerMove?.(info)
      this.parent.getCurrent()?.onPointerUp?.(info)
      return
    }

    this.parent.transition('idle')
    this.editor.run(
      () => {
        this.editor.selectNone()
        this.editor.setHoveredShape(null)
      },
      { history: 'ignore' },
    )
  }

  override onPointerMove(info: TLPointerEventInfo) {
    if (info.pointerId !== this.down.pointerId || !this.editor.inputs.isDragging) return

    this.start_tool()
    this.parent.getCurrent()?.onPointerMove?.(info)
  }

  override onLongPress(info: TLPointerEventInfo) {
    if (info.pointerId === this.down.pointerId) this.start_tool()
  }

  // Start at the original pen-down with its pressure, never at the drag threshold.
  private start_tool() {
    this.parent.transition('idle')
    const idle = this.parent.getCurrent()
    assert(typeof idle?.onPointerDown === 'function', 'the native idle tool takes a press')
    idle.onPointerDown(this.down)
  }

  override onCancel() {
    this.parent.transition('idle')
  }

  override onInterrupt = this.onCancel
  override onComplete = this.onCancel
}

class BoardPen extends DrawShapeTool {
  static override children() {
    return [...super.children(), BlankPress]
  }

  override onPointerDown(info: TLPointerEventInfo) {
    blank_press(this, info)
  }
}

// The eraser takes ink first (`eraser_ink_first.ts`). Its own handlers run before its state's,
// so the lift is seen here before the rub's state takes what is marked.
class BoardEraser extends EraserTool {
  static override children() {
    return [...super.children(), BlankPress]
  }

  override onPointerDown(info: TLPointerEventInfo) {
    if (this.getCurrent()?.id === 'idle') eraser_rub_start(this.editor)

    blank_press(this, info)
  }

  override onPointerUp() {
    this.rub_lift()
  }

  override onComplete() {
    this.rub_lift()
  }

  private rub_lift() {
    const state = this.getCurrent()?.id

    if (state === 'pointing' || state === 'erasing') eraser_rub_lift(this.editor)
  }
}

export const pencil_tools = [BoardPen, BoardEraser]

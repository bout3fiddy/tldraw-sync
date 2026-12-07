// With nothing held, where a finger is the pen (`finger.ts`), one finger moves the board as two
// do. Held still a moment first, it is the select tool's: a drag from a shape moves it, a drag
// across the empty board chooses what it crosses, and a lift chooses what is under it. A tap on
// the empty board lets go of what was chosen; a tap on a shape is the shape's own, for the
// drawings' controls (`scripts_layer.tsx`). A press on what is chosen is the select tool's at
// once, handles and all. The drawings' grips and scrolling blocks hear a finger first, on the
// editor's container above the canvas, and keep it from here. A second finger makes it tldraw's
// pinch, which hears touches and not these pointers.

import { getPointerInfo, setPointerCapture, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { tap_slop_px } from './contacts'
import { finger_uses_board } from './finger'

// Long enough to tell a hold from the start of a drag, short of the iPad's own long press.
export const finger_hold_ms = 300

// Room round what is chosen for its handles, which a finger meets from outside it.
const handle_room_px = 24

// A finger still this long before it lifts lets the board stop where it is.
const slide_rest_ms = 50

type Point = { x: number; y: number }

type Press = {
  readonly pointer: number
  readonly down: PointerEvent
  readonly from: Point
  readonly camera: Point & { z: number }
  at: Point
  at_ms: number
  speed: Point
  timer: number
  panning: boolean
}

export function finger_board_install(editor: Editor): () => void {
  const canvas = editor.getContainer().querySelector<HTMLElement>('.tl-canvas')
  assert(canvas !== null, 'The board mounts with its canvas.')
  return new FingerBoard(editor, canvas).listen()
}

class FingerBoard {
  private press: Press | null = null

  // Fingers kept from the canvas until each lifts: the one moving the board, and any beside it.
  private readonly kept = new Set<number>()

  // The finger handed to the select tool, whose cancel the canvas would not pass on.
  private handed: number | null = null

  constructor(
    private readonly editor: Editor,
    private readonly canvas: HTMLElement,
  ) {}

  listen(): () => void {
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    const on = (name: string, handle: (event: PointerEvent) => void) =>
      this.canvas.addEventListener(name, handle as EventListener, options)
    on('pointerdown', this.down)
    on('pointermove', this.move)
    on('pointerup', (event) => this.lift(event, true))
    on('pointercancel', (event) => this.lift(event, false))
    return () => {
      events.abort()
      this.press_drop()
      this.kept.clear()
      this.handed = null
    }
  }

  private down = (event: PointerEvent) => {
    // A second finger beside a kept one: the two are the pinch's, and the board stops following.
    if (this.kept.size > 0) {
      this.kept.add(event.pointerId)
      this.press_drop()
      event.stopPropagation()
      return
    }

    if (!this.mine(event)) return

    event.stopPropagation()
    this.editor.stopCameraAnimation()
    const { pointerId: pointer, clientX: x, clientY: y, timeStamp: at_ms } = event
    const camera = { ...this.editor.getCamera() }
    const at = { x, y }
    const speed = { x: 0, y: 0 }
    const still = { timer: 0, panning: false }
    const press: Press = { pointer, down: event, from: at, camera, at, at_ms, speed, ...still }
    press.timer = window.setTimeout(() => this.hand(press), finger_hold_ms)
    this.press = press
    this.kept.add(pointer)

    // The finger's moves come to the canvas even once what it began on is gone from under it.
    setPointerCapture(this.canvas, event)
  }

  // One finger, alone, on the board itself, away from what is chosen and from text being written.
  private mine(event: PointerEvent): boolean {
    const editor = this.editor

    if (event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0) return false

    if (!finger_uses_board(editor) || editor.getEditingShapeId() !== null) return false

    if (editor.inputs.getIsPinching()) return false

    const chosen = editor.getSelectionPageBounds()

    if (chosen === null || chosen === undefined) return true

    const room = handle_room_px / editor.getZoomLevel()
    const point = editor.screenToPage({ x: event.clientX, y: event.clientY })
    return !chosen.clone().expandBy(room).containsPoint(point)
  }

  private move = (event: PointerEvent) => {
    if (!this.kept.has(event.pointerId)) return

    event.stopPropagation()
    const press = this.press

    if (press === null || event.pointerId !== press.pointer) return

    // A Pencil met the board: from now on a finger moves it only in pairs.
    if (!finger_uses_board(this.editor)) return this.press_drop()

    const at = { x: event.clientX, y: event.clientY }
    const elapsed_ms = Math.max(1, event.timeStamp - press.at_ms)
    press.speed = {
      x: press.speed.x * 0.4 + ((at.x - press.at.x) / elapsed_ms) * 0.6,
      y: press.speed.y * 0.4 + ((at.y - press.at.y) / elapsed_ms) * 0.6,
    }
    press.at = at
    press.at_ms = event.timeStamp

    if (!press.panning && Math.hypot(at.x - press.from.x, at.y - press.from.y) <= tap_slop_px) {
      return
    }

    window.clearTimeout(press.timer)
    press.panning = true
    const { camera, from } = press
    const x = camera.x + (at.x - from.x) / camera.z
    const y = camera.y + (at.y - from.y) / camera.z
    this.editor.setCamera({ x, y, z: camera.z })
  }

  private lift = (event: PointerEvent, up: boolean) => {
    if (event.pointerId === this.handed) return this.handed_lift(event, up)

    if (!this.kept.delete(event.pointerId)) return

    event.stopPropagation()
    const press = this.press

    if (press === null || press.pointer !== event.pointerId) return

    this.press_drop()

    if (!up) return

    if (!press.panning) return this.tapped(press)

    // The board glides on as a thrown one does, unless the finger stopped before it lifted.
    const speed = Math.min(Math.hypot(press.speed.x, press.speed.y), 2)
    const thrown = event.timeStamp - press.at_ms < slide_rest_ms && speed > 0.1

    if (thrown) this.editor.slideCamera({ speed, direction: { ...press.speed, z: 0 } })
  }

  // Held still: from here the press is the select tool's, as a Pencil's is, from where it rests.
  private hand(press: Press) {
    if (this.press !== press || press.panning || !finger_uses_board(this.editor)) return

    this.press = null
    this.kept.delete(press.pointer)
    this.handed = press.pointer
    const info = getPointerInfo(this.editor, press.down)
    const point = { x: press.at.x, y: press.at.y, z: press.down.pressure }
    const down = { type: 'pointer', target: 'canvas', name: 'pointer_down' } as const
    this.editor.dispatch({ ...down, ...info, point })
  }

  // The canvas tells the select tool of the lift, but not of a cancel of a press it never saw.
  private handed_lift(event: PointerEvent, up: boolean) {
    this.handed = null

    if (up) return

    event.stopPropagation()
    this.editor.interrupt()
    const info = { ...getPointerInfo(this.editor, event), button: 0 }
    this.editor.dispatch({ type: 'pointer', target: 'canvas', name: 'pointer_up', ...info })
  }

  // A tap on the empty board lets go of what was chosen.
  private tapped(press: Press) {
    const editor = this.editor

    if (editor.getSelectedShapeIds().length === 0) return

    const margin = editor.options.hitTestMargin / editor.getZoomLevel()
    const point = editor.screenToPage(press.at)

    if (editor.getShapeAtPoint(point, { margin, renderingOnly: true }) === undefined) {
      editor.selectNone()
    }
  }

  private press_drop() {
    if (this.press !== null) window.clearTimeout(this.press.timer)

    this.press = null
  }
}

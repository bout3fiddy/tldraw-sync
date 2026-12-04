// The switch of an interactive drawing: its controls, floating on the drawing's top edge (or
// under its bottom edge when the top has no room) and going away with it. It is there only
// for a revision whose views differ, and only while the current revision is on show. It has
// no header: each control says in words what it changes.
// When the row would cover the drawing, or dwarf it, it folds to one handle that names the
// view on show and opens the whole switch. The handle rests clear of the drawing: above it,
// under it, or failing both under the board's title, among the board's own instruments.
//
// A choice changes the drawing on this screen only (`native_view_choice.tsx`). The switch never
// moves the camera, and never takes the pen's ink: the Pencil writes straight through it, and
// only a finger, a mouse or the keyboard chooses. Tab reaches it after the canvas, arrows
// change a choice or a step, Space or Enter flips a toggle, and Escape returns to the canvas.

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { atom, useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import type { SceneControl, ViewState } from '../shared/scene_controls'
import { use_board_menu } from './board_menu'
import { board_loading } from './board_store'
import { bounds_measure, native_view_envelope } from './native_view_envelope'
import { icon_check_small, icon_fold, icon_step_back, icon_step_next } from './icons'
import type { BoxModel as SceneEnvelope } from 'tldraw'

// Room kept clear of the board's own instruments: the title and Chat along the top, and the
// tool strip down the left. The switch keeps this far above the drawing it belongs to.
const top_clear_px = 80
const left_clear_px = 80
const edge_px = 16
const gap_px = 12

// The key and tldraw's notice along the canvas's foot.
const bottom_clear_px = 76

// Zoomed this far out, the switch would dwarf the drawing it changes, so it folds.
const width_ratio_max = 2

// What the switch says after each choice, so a screen reader hears where it went.
const scope_words = 'Changes this drawing on this screen only.'

type Size = { w: number; h: number }
type Spot = { left: number; top: number }
type Place = { kind: 'hidden' } | { kind: 'folded' } | ({ kind: 'inline' } & Spot)

// The handle of a folded switch: its height, the most room it takes, and where it rests when
// the drawing leaves no room above or under itself: under the board's title.
const handle_h_px = 44
const handle_w_px = 256
const handle_rest: Spot = { left: 16, top: 76 }

// What the switch shows and changes: a drawing's controls and the view chosen on this screen.
export type SwitchChoice = {
  readonly controls: readonly SceneControl[]
  readonly state: ViewState
  readonly choose: (control: string, value: string) => boolean
}

// The switch over one drawing. Keyed by the drawing, so a new one starts unfolded.
export function SwitchPlaced({ editor, choice }: { editor: Editor; choice: SwitchChoice }) {
  const [open, open_set] = useState(false)
  const actions = useMemo(
    () => [
      {
        label: 'Drawing views…',
        run: () => open_set(true),
        disabled: false,
      },
    ],
    [],
  )
  use_board_menu(actions)
  const words = use_announcement(choice)
  const paged =
    choice.controls.length > rows_per_page ||
    choice.controls.some(
      ({ kind, options }) => kind === 'choice' && options.length > radios_per_page,
    )
  return (
    <>
      {!open && (
        <SwitchInline editor={editor} choice={choice} paged={paged} unfold={() => open_set(true)} />
      )}
      {open && (
        <SwitchPanel
          editor={editor}
          choice={choice}
          close={() => {
            open_set(false)
            canvas_focus(editor)
          }}
        />
      )}
      <p className="visually-hidden" role="status">
        {words}
      </p>
    </>
  )
}

type InlineProps = { editor: Editor; choice: SwitchChoice; paged: boolean; unfold: () => void }

// A paged switch belongs in the scrollable panel. Only measure a drawing's ordinary inline tabs.
function SwitchInline({ editor, choice, paged, unfold }: InlineProps) {
  const measure = useRef<HTMLDivElement>(null)
  const { controls } = choice
  const envelope = useMemo(() => native_view_envelope(editor, controls), [editor, controls])
  const measured = useMemo(() => atom('bounds measured', false), [editor])

  // Counted once the whole drawing has arrived: a board opens on one view of many, and the
  // others' shapes follow it in.
  const whole = useValue('board whole', () => board_loading(editor.store)?.whole.get() ?? true, [
    editor,
  ])
  useEffect(() => (whole ? bounds_measure(editor, measured) : undefined), [editor, measured, whole])

  // Only an inline switch needs page geometry. A camera move projects the current bounds;
  // neither measuring the controls nor choosing a view rebuilds that drawing-wide envelope.
  // The switch has no place until the page has been measured, after the board is on screen.
  const seen = useValue(
    'switch envelope',
    () => (measured.get() ? envelope_seen(editor, envelope.get()) : null),
    [editor, envelope, measured],
  )
  const room = switch_room(seen)
  const size = use_size(measure)
  const place = switch_place(seen, paged ? { w: Infinity, h: 0 } : size)
  return (
    <>
      {!paged && (
        <div
          className="switch switch--measure"
          ref={measure}
          style={{ maxWidth: room }}
          aria-hidden="true"
        >
          <SwitchRows choice={choice} idle />
        </div>
      )}
      {place.kind === 'folded' && seen !== null && (
        <SwitchHandle editor={editor} choice={choice} seen={seen} unfold={unfold} />
      )}
      {place.kind === 'inline' && (
        <SwitchFrame
          editor={editor}
          style={{ left: place.left, top: place.top, maxWidth: room }}
          onEscape={() => canvas_focus(editor)}
        >
          <SwitchRows choice={choice} idle={false} />
        </SwitchFrame>
      )}
    </>
  )
}

// The drawing's corners on the screen, or null when none of it is in view.
function envelope_seen(editor: Editor, envelope: SceneEnvelope | null) {
  if (envelope === null) return null

  const screen = editor.getViewportScreenBounds()
  const near = editor.pageToViewport({ x: envelope.x, y: envelope.y })
  const far = editor.pageToViewport({
    x: envelope.x + envelope.w,
    y: envelope.y + envelope.h,
  })
  const away = far.x < 0 || far.y < 0 || near.x > screen.w || near.y > screen.h
  assert(far.x >= near.x && far.y >= near.y, 'a drawing has no negative extent on screen')
  return away ? null : { screen, near, far, left: Math.max(near.x, left_clear_px) }
}

// How wide the switch may be where it rests: from its left edge to the canvas's right edge.
// Its controls wrap into lines within that.
function switch_room(seen: ReturnType<typeof envelope_seen>): number {
  const room = seen === null ? 0 : Math.floor(seen.screen.w - edge_px - seen.left)
  return Math.max(room, 0)
}

// Where the switch goes: on the drawing's top edge, or else under its bottom edge, wherever it
// fits clear of the board's instruments; folded when it would cover the drawing, or dwarf it;
// nowhere when the drawing is off screen.
function switch_place(seen: ReturnType<typeof envelope_seen>, size: Size | null): Place {
  if (seen === null || size === null) return { kind: 'hidden' }

  const { screen, near, far, left } = seen
  const above = near.y - gap_px - size.h
  const below = far.y + gap_px
  const wide =
    left + size.w > screen.w - edge_px || size.w > Math.max(far.x - near.x, 1) * width_ratio_max
  assert(size.w >= 0 && size.h >= 0, 'a measured switch has a size')

  // A cropped envelope can span distant parts of a board. Its edge is not a local anchor.
  if (wide || far.x - near.x > screen.w || far.y - near.y > screen.h) return { kind: 'folded' }

  if (above >= top_clear_px) return { kind: 'inline', left, top: above }

  if (below + size.h <= screen.h - bottom_clear_px) return { kind: 'inline', left, top: below }

  return { kind: 'folded' }
}

type Seen = NonNullable<ReturnType<typeof envelope_seen>>

// Where a folded switch's handle rests: above everything on the page, drawn by anyone, or
// under it, when that is clear of the board's instruments and on screen, and else under the
// title.
function handle_spot(seen: Seen, top: number, foot: number): Spot {
  const { screen } = seen
  const left = Math.min(seen.left, screen.w - edge_px - handle_w_px)
  const above = Math.min(seen.near.y, top) - gap_px - handle_h_px
  const below = Math.max(seen.far.y, foot) + gap_px
  assert(handle_h_px > 0 && handle_w_px > 0, 'a handle has a size')
  assert(foot >= top, 'a page has no negative height on screen')

  if (left < left_clear_px) return handle_rest

  if (above >= top_clear_px) return { left, top: above }

  return below + handle_h_px <= screen.h - bottom_clear_px ? { left, top: below } : handle_rest
}

// The top and the foot of everything on the page, on the screen. Measuring them visits every
// shape, so it is done for a folded switch alone and never for a stroke under way: those stand
// as they were until the pen lifts.
function use_page_reach(editor: Editor): { top: number; foot: number } {
  const last = useRef<{ y: number; h: number }>({ y: 0, h: 0 })
  const reach = useValue(
    'page reach',
    () => {
      if (editor.isIn('draw.drawing')) return last.current

      const { y, h } = editor.getCurrentPageBounds() ?? { y: 0, h: 0 }
      last.current = { y, h }
      return last.current
    },
    [editor],
  )
  return useValue(
    'page reach seen',
    () => ({
      top: editor.pageToViewport({ x: 0, y: reach.y }).y,
      foot: editor.pageToViewport({ x: 0, y: reach.y + reach.h }).y,
    }),
    [editor, reach],
  )
}

type HandleProps = { editor: Editor; choice: SwitchChoice; seen: Seen; unfold: () => void }

// The folded switch: one control that names the view on show and opens the whole switch. The
// Pencil writes through it, as through the switch.
function SwitchHandle({ editor, choice, seen, unfold }: HandleProps) {
  const { top, foot } = use_page_reach(editor)
  const place = handle_spot(seen, top, foot)
  const frame = useRef<HTMLDivElement>(null)
  const [first] = choice.controls
  assert(first !== undefined, 'a switch has a control')
  const alone = choice.controls.length === 1 && first.kind === 'choice'
  const shown = first.options.find((option) => option.value === choice.state[first.id])
  assert(!alone || shown !== undefined, 'a chosen value is one of its control')
  const words = alone ? `${first.label}, ${shown?.label}` : 'Views'
  return (
    <div
      ref={frame}
      className="switch-handle"
      style={{ left: place.left, top: place.top }}
      onPointerDownCapture={(event) => pen_through(event, frame.current)}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button type="button" aria-label={`${words}. Show this drawing’s views`} onClick={unfold}>
        {alone ? <span className="switch-handle__label">{first.label}</span> : 'Views'}
        {alone && <span className="switch-handle__value">{shown?.label}</span>}
        {icon_fold}
      </button>
    </div>
  )
}

// The switch's own size, measured on an unseen copy of its inline form laid out in `room`. A
// control too wide for the room overflows it, and the overflow is measured too.
function use_size(ref: React.RefObject<HTMLDivElement>): Size | null {
  const [size, size_set] = useState<Size | null>(null)
  useLayoutEffect(() => {
    const element = ref.current

    if (element === null) return

    const read = () => {
      const w = Math.ceil(Math.max(element.offsetWidth, element.scrollWidth))
      const h = Math.ceil(Math.max(element.offsetHeight, element.scrollHeight))
      size_set((last) => (last?.w === w && last.h === h ? last : { w, h }))
    }

    // ResizeObserver reports the initial box and subsequent reflows before paint.
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return size
}

// The words for the last choice made here: the control, its value and where that is among its
// values. Nothing is said for the view a revision opens in.
function use_announcement(choice: SwitchChoice): string {
  const [words, words_set] = useState('')
  const last = useRef<ViewState>(choice.state)
  useEffect(() => {
    const before = last.current
    last.current = choice.state
    const changed = choice.controls.find((control) => {
      return before[control.id] !== choice.state[control.id]
    })

    if (changed === undefined) return

    const index = changed.options.findIndex((o) => o.value === choice.state[changed.id])
    const option = changed.options[index]
    assert(option !== undefined, 'a chosen value is one of its control')
    const count = `${index + 1} of ${changed.options.length}`
    words_set(`${changed.label}, ${option.label}, ${count}. ${scope_words}`)
  }, [choice.state, choice.controls])
  return words
}

type FrameProps = {
  editor: Editor
  className?: string
  style?: React.CSSProperties
  id?: string

  // What Escape does here: by default, return to the canvas.
  onEscape: () => void
  children: React.ReactNode
}

// The switch's frame. A press of the Pencil goes through it to the canvas, as if the switch
// were not there; a finger or a mouse reaches its buttons. Keys typed in it go no further.
// tldraw listens for keys on its container, below the page's own handlers, and would take
// Escape to put the pen down: each key but Tab is marked as handled before it gets there.
function SwitchFrame(props: FrameProps) {
  const { editor, className = 'switch', style, id, onEscape, children } = props
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = frame.current
    assert(element !== null, 'the frame is mounted')
    const mark = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Tab') editor.markEventAsHandled(event)
    }
    element.addEventListener('keydown', mark)
    element.addEventListener('keyup', mark)
    return () => {
      element.removeEventListener('keydown', mark)
      element.removeEventListener('keyup', mark)
    }
  }, [editor])
  const key_down = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Tab') return

    event.stopPropagation()

    if (event.key !== 'Escape' || event.defaultPrevented) return

    event.preventDefault()
    onEscape()
  }
  return (
    <div
      ref={frame}
      id={id}
      className={className}
      role="group"
      aria-label="Views of this drawing"
      style={style}
      onPointerDownCapture={(event) => pen_through(event, frame.current)}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={key_down}
    >
      {children}
    </div>
  )
}

// Back to the canvas, holding whatever tool was held: the pen, unless it was put down.
function canvas_focus(editor: Editor): void {
  const container = editor.getContainer()
  assert(container instanceof HTMLElement, 'the canvas has a container')
  container.focus({ preventScroll: true })
}

// Hand the pen down to the canvas, which captures that pointer for the rest of the stroke.
// Only the hit test needs to see through the switch; the browser may never deliver the lift.
export function pen_through(event: ReactPointerEvent<HTMLElement>, frame: HTMLElement | null) {
  if (event.pointerType !== 'pen' || frame === null) return

  event.preventDefault()
  event.stopPropagation()
  const native = event.nativeEvent
  const target = native.target

  if (target instanceof Element && target.hasPointerCapture(native.pointerId)) {
    target.releasePointerCapture(native.pointerId)
  }

  const previous = frame.style.pointerEvents
  let below: Element | null
  frame.style.pointerEvents = 'none'

  try {
    below = document.elementFromPoint(native.clientX, native.clientY)
  } finally {
    frame.style.pointerEvents = previous
  }

  assert(below === null || !frame.contains(below), 'the press goes past the switch')
  below?.dispatchEvent(new PointerEvent('pointerdown', pointer_init(native)))
}

function pointer_init(native: PointerEvent): PointerEventInit {
  const { pointerId, pointerType, isPrimary, pressure, tiltX, tiltY, width, height } = native
  const { clientX, clientY, screenX, screenY, button, buttons } = native
  const { altKey, ctrlKey, metaKey, shiftKey } = native
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    pointerId,
    pointerType,
    isPrimary,
    pressure,
    tiltX,
    tiltY,
    width,
    height,
    clientX,
    clientY,
    screenX,
    screenY,
    button,
    buttons,
    altKey,
    ctrlKey,
    metaKey,
    shiftKey,
  }
}

type PanelProps = { editor: Editor; choice: SwitchChoice; close: () => void }

// The board menu can open the controls even when the drawing is outside the viewport.
function SwitchPanel({ editor, choice, close }: PanelProps) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>('button:enabled:not([tabindex="-1"])')
      ?.focus({ preventScroll: true })
  }, [])
  return (
    <div className="switch-fold" ref={panel}>
      <SwitchFrame editor={editor} className="switch switch--panel" onEscape={close}>
        <SwitchRows choice={choice} idle={false} />
        <button type="button" className="switch__close" onClick={close}>
          Done
        </button>
      </SwitchFrame>
    </div>
  )
}

// These are window sizes, not schema limits. Paging through controls or options does not
// select anything. The panel mounts only the rows and radio buttons on the current pages.
const rows_per_page = 8
const radios_per_page = 12

function use_window(count: number, size: number, selected: number, label: string, idle: boolean) {
  const current = Math.floor(selected / size)
  const [browsed, browse] = useState({ selected, page: current })

  if (browsed.selected !== selected) browse({ selected, page: current })

  const last = Math.max(0, Math.ceil(count / size) - 1)
  const page = Math.min(last, browsed.page)
  const show = (index: number) => browse({ selected, page: index })
  const pager = last > 0 && (
    <div className="switch__row" role="group" aria-label={label}>
      <button
        className="switch__step"
        type="button"
        aria-label={`Previous ${label}`}
        disabled={page === 0}
        tabIndex={idle ? -1 : 0}
        onClick={() => show(page - 1)}
      >
        {icon_step_back}
      </button>
      <span className="switch__count">
        {page + 1} / {last + 1}
      </span>
      <button
        className="switch__step"
        type="button"
        aria-label={`Next ${label}`}
        disabled={page === last}
        tabIndex={idle ? -1 : 0}
        onClick={() => show(page + 1)}
      >
        {icon_step_next}
      </button>
    </div>
  )
  return { start: page * size, pager, show }
}

type RowsProps = { choice: SwitchChoice; idle: boolean }

// One row for each control, in the scene's order. `idle` draws the rows for measuring only.
function SwitchRows({ choice, idle }: RowsProps) {
  const controls = choice.controls
  const { start, pager } = use_window(controls.length, rows_per_page, 0, 'controls', idle)
  const choose = (control: string, value: string) => {
    if (!idle) choice.choose(control, value)
  }
  return (
    <>
      {pager}
      {controls.slice(start, start + rows_per_page).map((control) => {
        const value = choice.state[control.id] ?? ''
        const props = { control, value, choose, idle }

        if (control.kind === 'toggle') return <ToggleRow key={control.id} {...props} />

        if (control.kind === 'steps') return <StepsRow key={control.id} {...props} />

        return <ChoiceRow key={control.id} {...props} />
      })}
    </>
  )
}

type RowProps = {
  control: SceneControl
  value: string
  idle: boolean
  choose: (control: string, value: string) => void
}

// The value a key moves to among a control's values: arrows step, Home and End jump. Null
// for any other key, or a step past either end.
export function value_after_key(control: SceneControl, value: string, key: string) {
  const index = control.options.findIndex((option) => option.value === value)
  const last = control.options.length - 1
  assert(index >= 0, 'the value is one of the control')
  const moves: Record<string, number> = {
    ArrowRight: index + 1,
    ArrowDown: index + 1,
    ArrowLeft: index - 1,
    ArrowUp: index - 1,
    Home: 0,
    End: last,
  }
  const next = moves[key]

  if (next === undefined || next < 0 || next > last) return null

  return control.options[next]?.value ?? null
}

function RowLabel({ id, control }: { id: string; control: SceneControl }) {
  return (
    <span className="switch__label" id={id}>
      <span className="switch__swatch" aria-hidden="true" />
      {control.label}
    </span>
  )
}

// Within the mounted window, move focus before returning the keystroke. Across a page
// boundary the radio does not exist until the new choice renders; finish before paint.
function use_radio_focus() {
  const group = useRef<HTMLDivElement>(null)
  const pending = useRef<string | null>(null)
  const focus = (value: string) => {
    const button = group.current?.querySelector<HTMLButtonElement>(`[data-value="${value}"]`)
    pending.current = button ? null : value
    button?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (pending.current !== null) focus(pending.current)
  })
  return { group, focus }
}

// A choice between labelled values: one radio button each, the chosen one in ink with a tick.
// Arrows move the choice and the focus together.
function ChoiceRow({ control, value, idle, choose }: RowProps) {
  const label_id = useId()
  const selected = useMemo(
    () => control.options.findIndex((o) => o.value === value),
    [control, value],
  )
  const { start, pager, show } = use_window(
    control.options.length,
    radios_per_page,
    selected,
    `options: ${control.label}`,
    idle,
  )
  const { group, focus } = use_radio_focus()
  const keyed = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = (event.target as HTMLElement).closest('button')?.dataset.value

    if (from === undefined) return

    const next = value_after_key(control, from, event.key)

    if (next === null) return

    event.preventDefault()
    focus(next)

    if (next === value) show(Math.floor(selected / radios_per_page))

    choose(control.id, next)
  }
  return (
    <div
      className="switch__row"
      ref={group}
      role="radiogroup"
      aria-labelledby={label_id}
      onKeyDown={keyed}
    >
      <RowLabel id={label_id} control={control} />
      {pager}
      {control.options.slice(start, start + radios_per_page).map((option, i) => {
        const checked = option.value === value
        const selected_here = selected >= start && selected < start + radios_per_page
        const tabbable = checked || (!selected_here && i === 0)
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            className="switch__option"
            aria-checked={checked}
            tabIndex={tabbable && !idle ? 0 : -1}
            data-value={option.value}
            onClick={() => choose(control.id, option.value)}
          >
            {checked && icon_check_small}
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

// Steps in order: back, where it is, and on. Arrows step too.
function StepsRow({ control, value, idle, choose }: RowProps) {
  const label_id = useId()
  const index = control.options.findIndex((option) => option.value === value)
  const option = control.options[index]
  assert(option !== undefined, 'the value is one of the steps')
  const go = (key: string) => {
    const next = value_after_key(control, value, key)

    if (next !== null) choose(control.id, next)

    return next !== null
  }
  const keyed = (event: KeyboardEvent<HTMLDivElement>) => {
    if (go(event.key)) event.preventDefault()
  }
  const tab_index = idle ? -1 : 0
  return (
    <div className="switch__row" role="group" aria-labelledby={label_id} onKeyDown={keyed}>
      <RowLabel id={label_id} control={control} />
      <button
        type="button"
        className="switch__step"
        aria-label={`Back: ${control.label}`}
        disabled={index === 0}
        tabIndex={tab_index}
        onClick={() => go('ArrowLeft')}
      >
        {icon_step_back}
      </button>
      <span className="switch__now" aria-live="off">
        {option.label}
        <span className="switch__count">
          {index + 1} of {control.options.length}
        </span>
      </span>
      <button
        type="button"
        className="switch__step"
        aria-label={`Next: ${control.label}`}
        disabled={index === control.options.length - 1}
        tabIndex={tab_index}
        onClick={() => go('ArrowRight')}
      >
        {icon_step_next}
      </button>
    </div>
  )
}

// A toggle: one switch, named by its control, on or off.
function ToggleRow({ control, value, idle, choose }: RowProps) {
  const on = value === 'on'
  assert(on || value === 'off', 'a toggle is on or off')
  return (
    <div className="switch__row">
      <button
        type="button"
        role="switch"
        className="switch__toggle"
        aria-checked={on}
        tabIndex={idle ? -1 : 0}
        onClick={() => choose(control.id, on ? 'off' : 'on')}
      >
        <span className="switch__swatch" aria-hidden="true" />
        {control.label}
        <span className="switch__track" data-on={on} aria-hidden="true">
          <span className="switch__thumb" />
        </span>
      </button>
    </div>
  )
}

// The drawing tools, down the left edge under the hand that is not holding the Pencil: pen and
// eraser, undo and redo, and at the foot Fit and Paste, and nothing else. Paste is always there:
// the board cannot see the clipboard without asking. The pen and the eraser are one choice:
// pressing one lets go of the other, and pressing the one already held puts both down, leaving
// the pointer, which selects and moves shapes. Both tools edit the shared drawing.
//
// Held, the pen also listens: talk while sketching (`talk_board.tsx`). Its own cell grows
// downward in place and nothing is added beside it. The board's menu starts it too, for hands
// and keys that cannot hold.

import { useContext, useState, type ReactNode } from 'react'
import { DefaultColorStyle, useEditor, useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { icon_eraser, icon_fit, icon_paste, icon_pen, icon_redo, icon_undo } from './icons'
import { camera_fit } from './surface_fit'
import { use_press_hold } from './press_hold'
import { TalkBoard, TalkRunning } from './talk_board'
import type { TalkTake } from './talk_take'

// The one ink the pen writes in: tldraw's black, which the chrome is drawn in too.
export const pen_ink = 'black'

// The tool held when neither the pen nor the eraser is: tldraw's pointer.
export const pointer_tool = 'select'

type HeldTool = 'draw' | 'eraser'

// What pressing a tool does: take it up, or put it down if it is already held. Pure, so the
// strip's whole rule can be checked without a canvas.
export function tool_after_press(current: string, pressed: HeldTool): string {
  assert(pressed === 'draw' || pressed === 'eraser', 'only the pen and eraser are held')
  const next = current === pressed ? pointer_tool : pressed
  assert(next !== current || current === pointer_tool, 'a press always changes the tool')
  return next
}

// Takes up the pen in its one ink, or puts down whichever tool is held.
export function tool_press(editor: Editor, pressed: HeldTool): void {
  const next = tool_after_press(editor.getCurrentToolId(), pressed)

  if (next === 'draw') pen_ink_set(editor)

  editor.setCurrentTool(next)
  assert(editor.getCurrentToolId() === next, 'the pressed tool is held')
}

// New ink is black, whatever colour an earlier visit or a taken shape left set for the next.
export function pen_ink_set(editor: Editor): void {
  if (editor.getStyleForNextShape(DefaultColorStyle) !== pen_ink) {
    editor.setStyleForNextShapes(DefaultColorStyle, pen_ink)
  }

  assert(editor.getStyleForNextShape(DefaultColorStyle) === pen_ink, 'the pen writes in black')
}

// `paste` puts the clipboard's picture on the canvas; without it, as for a guest, who brings no
// pictures to the owner's computer, there is no Paste.
export function ToolStrip({ paste }: { paste?: () => Promise<void> }) {
  const editor = useEditor()
  const tool = useValue('tool', () => editor.getCurrentToolId(), [editor])
  const undo_possible = useValue('undo', () => editor.getCanUndo(), [editor])
  const redo_possible = useValue('redo', () => editor.getCanRedo(), [editor])
  const empty = useValue('empty', () => editor.getCurrentPageShapeIds().size === 0, [editor])
  const take = useContext(TalkBoard)?.take ?? null
  return (
    <div className="toolside">
      <nav
        className="strip"
        aria-label="Drawing tools"
        data-tool={tool}
        onPointerDown={(event) => event.stopPropagation()}

        // The editor cancels edge touches (including taps on SVG children of buttons).
        // Leave strip touches to the browser: one click on release, never one on pen-up too.
        onTouchStartCapture={(event) => event.stopPropagation()}
      >
        {take === null || take.ability === 'none' ? (
          <StripButton
            label="Pen"
            active={tool === 'draw'}
            onPress={() => tool_press(editor, 'draw')}
          >
            {icon_pen}
          </StripButton>
        ) : (
          <PenCell take={take} active={tool === 'draw'} />
        )}
        <StripButton
          label="Eraser"
          active={tool === 'eraser'}
          onPress={() => tool_press(editor, 'eraser')}
        >
          {icon_eraser}
        </StripButton>
        <div className="strip__space" />
        <StripButton label="Undo" disabled={!undo_possible} onPress={() => editor.undo()}>
          {icon_undo}
        </StripButton>
        <StripButton label="Redo" disabled={!redo_possible} onPress={() => editor.redo()}>
          {icon_redo}
        </StripButton>
        <div className="strip__space" />
        <StripButton label="Fit drawing" disabled={empty} onPress={() => drawing_fit(editor)}>
          {icon_fit}
        </StripButton>
        {paste && (
          <StripButton label="Paste picture" onPress={() => void paste()}>
            {icon_paste}
          </StripButton>
        )}
      </nav>
    </div>
  )
}

// The whole drawing brought into view, wherever the person has wandered.
export function drawing_fit(editor: Editor): void {
  const box = editor.getCurrentPageBounds()
  assert(box !== undefined || editor.getCurrentPageShapeIds().size === 0, 'shapes have bounds')

  if (box) camera_fit(editor, box)
}

// Takes up the pen, if it is not held, and starts a take with it.
export function talk_start(editor: Editor, take: TalkTake): void {
  if (take.startable() && editor.getCurrentToolId() !== 'draw') tool_press(editor, 'draw')

  take.start(editor)
}

// The pen, whose hold starts a take. The button stays one and the same while its cell grows,
// so the press that started the take ends on it, and the pen can be put down and taken up
// while the take runs.
function PenCell({ take, active }: { take: TalkTake; active: boolean }) {
  const editor = useEditor()
  const phase = useValue('talk phase', () => take.phase.get(), [take])
  const [swelling, swelling_set] = useState(false)
  const hold = use_press_hold({
    able: () => take.phase.get() === 'idle',
    sure: () => {
      swelling_set(true)
      take.prime()
    },
    held: () => {
      swelling_set(false)
      talk_start(editor, take)
    },
    let_go: () => {
      swelling_set(false)
      take.unprime()
    },
  })
  return (
    <div className="strip__pen" data-phase={phase} data-swelling={swelling}>
      <button
        type="button"
        className="strip__button strip__pen-button"
        aria-label="Pen"
        aria-description="Hold to talk while sketching"
        title="Pen. Hold to talk while sketching"
        aria-pressed={active}
        {...hold.events}
        onClick={(event) => {
          if (hold.tapped(event)) tool_press(editor, 'draw')
        }}
      >
        {icon_pen}
        {phase === 'idle' && <span className="strip__pen-dots" aria-hidden="true" />}
      </button>
      {phase !== 'idle' && <TalkRunning take={take} />}
    </div>
  )
}

type StripButtonProps = {
  label: string
  active?: boolean
  disabled?: boolean
  onPress: () => void
  children: ReactNode
}

function StripButton(props: StripButtonProps) {
  const { label, active, disabled = false, onPress, children } = props
  return (
    <button
      type="button"
      className="strip__button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  )
}

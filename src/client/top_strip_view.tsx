// The pen's top left, drawn: folded, one round stone, Menu; open, a strip of the list of boards,
// Home, and the board's name after its project's, which opens the project's page. The views and
// pages of the drawing stand after it in the title slot, and fold with it. See top_strip.ts.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react'
import type { BoardProject } from '../shared/board_project'
import { icon_boards, icon_home, icon_row_opens } from './icons'
import { path_home, place_path, type Place } from './home_place'
import { motion_ease, motion_ms } from './motion'
import { strip_folds, strip_open, type StripPress } from './top_strip'

// Whether the strip is open on the board on screen, and its moves. While the list of boards is
// shown the strip is not on screen, and nothing folds it: it is as it was when the list closes.
export function use_strip(
  active: string | null,
  listed: boolean,
  toggle: RefObject<HTMLButtonElement>,
) {
  const [open_on, open_on_set] = useState<string | null>(null)
  const open = strip_open(open_on, active)
  const fold = useCallback(() => open_on_set(null), [])
  const unfold = useCallback(() => {
    open_on_set(active)
    window.requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }))
  }, [active, toggle])

  useEffect(() => {
    if (!open || listed) return

    // The views of a drawing or its pages, opened from the strip, are open.
    const opened = () => document.querySelector('.headline [aria-expanded="true"]') !== null
    const pressed = (event: PointerEvent) => {
      if (strip_folds(press_place(event.target), opened())) fold()
    }
    const keyed = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !strip_folds('escape', opened())) return

      const within = document.activeElement?.closest('.headline') !== null
      fold()

      if (within) window.requestAnimationFrame(() => toggle.current?.focus())
    }
    document.addEventListener('pointerdown', pressed, true)
    window.addEventListener('keydown', keyed, true)
    return () => {
      document.removeEventListener('pointerdown', pressed, true)
      window.removeEventListener('keydown', keyed, true)
    }
  }, [open, listed, fold, toggle])

  return { open, fold, unfold }
}

function press_place(target: EventTarget | null): StripPress {
  if (!(target instanceof Element)) return 'elsewhere'

  if (target.closest('.headline') !== null) return 'strip'

  return target.closest('.tl-canvas') !== null ? 'canvas' : 'elsewhere'
}

type StripProps = {
  toggle: RefObject<HTMLButtonElement>
  open: boolean
  title: string | null
  project: BoardProject | null

  // The list of boards the Boards button opens.
  rail: string
  onUnfold: () => void
  onBoards: () => void
  onPlace: (to: Place) => void
}

export function TopStrip({ toggle, open, title, project, rail, ...moves }: StripProps) {
  const root = useRef<HTMLDivElement>(null)
  use_unfurl(root, open)
  return (
    <div ref={root} className="title title--strip" data-folded={!open}>
      {open ? (
        <>
          <button
            ref={toggle}
            type="button"
            className="rail-toggle"
            aria-expanded={false}
            aria-controls={rail}
            aria-label="Boards"
            title="Boards"
            onClick={moves.onBoards}
          >
            {icon_boards}
          </button>
          <a
            className="rail-toggle title__home"
            href={path_home}
            draggable={false}
            aria-label="Home"
            title="Home"
            onClick={(event) => place_go(event, 'home', moves.onPlace)}
          >
            {icon_home}
          </a>
        </>
      ) : (
        <button
          ref={toggle}
          type="button"
          className="rail-toggle title__menu"
          aria-expanded={false}
          aria-label="Menu"
          title="Menu"
          onClick={moves.onUnfold}
        >
          {icon_boards}
          {icon_row_opens}
        </button>
      )}
      {title !== null && (
        <StripName name={title} project={project} open={open} onPlace={moves.onPlace} />
      )}
    </div>
  )
}

type NameProps = {
  name: string
  project: BoardProject | null
  open: boolean
  onPlace: (to: Place) => void
}

// The board's name, after its project's, which is a way to the project's page. Folded, it is
// still the page's heading, for a screen reader alone.
function StripName({ name, project, open, onPlace }: NameProps) {
  const to: Place | null = project === null ? null : `project-${project.id}`
  return (
    <h1 className="title__name">
      {project !== null && to !== null && open && (
        <a
          className="title__project"
          href={place_path(to, '')}
          draggable={false}
          onClick={(event) => place_go(event, to, onPlace)}
        >
          {project.name}
        </a>
      )}
      {project !== null && !open && <span className="title__project">{project.name}</span>}
      <span className="title__board">{name}</span>
    </h1>
  )
}

// A place is a real link, so it opens in a tab of its own with the usual modifier click.
function place_go(event: MouseEvent, to: Place, onPlace: (to: Place) => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

  if (event.altKey) return

  event.preventDefault()
  onPlace(to)
}

// Opened, the row comes out sideways from under the stone it was folded into, quickly: its
// moving edge is round, as the stone's is. It folds at once, out of the way of the drawing.
function use_unfurl(root: RefObject<HTMLDivElement>, open: boolean) {
  const was = useRef(open)
  useLayoutEffect(() => {
    const opened = open && !was.current
    was.current = open
    const row = root.current?.parentElement

    if (!opened || row === null || row === undefined) return

    const ms = motion_ms('standard')

    if (ms === 0) return

    // Past the stones' shadows, so they are whole while it moves.
    const reach_px = 12
    const box = row.getBoundingClientRect()
    const first = root.current!.firstElementChild!.getBoundingClientRect()
    const ends = [...row.children].map((child) => child.getBoundingClientRect().right)
    const from_px = Math.max(0, box.right - first.right - reach_px)
    const to_px = Math.max(0, box.right - Math.max(...ends) - reach_px)
    const clip = (right_px: number) =>
      `inset(-${reach_px}px ${right_px}px -${reach_px}px -${reach_px}px round 30px)`
    row.animate([{ clipPath: clip(from_px) }, { clipPath: clip(to_px) }], {
      duration: ms,
      easing: motion_ease(),
    })
  }, [open, root])
}

// The words of a take beside what they were said with, while it runs. Each drawing the take's
// phrases were said with has a thread from its ink to its words: the phrase being said opens
// there in a card, evergreen as its strokes are, and a phrase said folds to a pill of its first
// words. Phrases that share a shape share a thread, so a drawing tapped and talked about again
// gathers what was said of it. A thread hangs above its drawing, or below it where above is off
// the screen or on other drawings, and grows away from where it is tied.
//
// The layer takes no press: the Pencil writes through it. A tap no tool takes, a finger beside
// the Pencil or the Mac's hand, on a drawing's ink or on its words gives that drawing what is
// said next (`TalkTake.aim`); a tap on the paper lets go. Near a drawing is not on it: a long
// stroke's box, or the inside of a ring, is mostly paper, and a finger that points there, or at
// the words hung from the Chat button, gives nothing to what is under it. A screen watching the
// take (`talk_watch.tsx`) gives nothing at all.

import { useContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { Box, useEditor, useValue, type Editor, type TLShape, type VecLike } from 'tldraw'
import { pencil_quiet_ms } from './block_scroll'
import { contacts_listen } from './contacts'
import { contact_free } from './script_drags'
import { now_row, row_of, strip_rows, TalkBoard, VoiceBars, type Row } from './talk_board'
import { outlines_of } from './talk_shapes'
import { talk_phrases, type TakeShown } from './talk_take'

export type ThreadPhrase = { readonly n: number; readonly ids: readonly string[] }
export type Thread = { readonly ids: readonly string[]; readonly ns: readonly number[] }

// Phrases tied by the shapes they share, each thread in the order its first phrase was said.
export function threads_of(phrases: readonly ThreadPhrase[]): Thread[] {
  const threads: { ids: Set<string>; ns: number[] }[] = []

  for (const { n, ids } of phrases) {
    if (ids.length === 0) continue

    const joined = threads.filter((thread) => ids.some((id) => thread.ids.has(id)))
    const into = joined[0] ?? { ids: new Set<string>(), ns: [] }

    if (joined.length === 0) threads.push(into)

    for (const other of joined.slice(1)) {
      for (const id of other.ids) into.ids.add(id)

      into.ns.push(...other.ns)
      threads.splice(threads.indexOf(other), 1)
    }

    for (const id of ids) into.ids.add(id)

    into.ns.push(n)
  }

  return threads.map(({ ids, ns }) => ({ ids: [...ids], ns: ns.sort((a, b) => a - b) }))
}

// How far words stand from their ink; what they keep clear of: the title and the chat's button
// along the top of the canvas, and its edges; and how far into the words their thread is tied.
const gap_px = 28
const top_clear_px = 76
const edge_px = 12
const lead_open_px = 28
const lead_pill_px = 19

// A tap this near a drawing, on the screen, is on it.
const tap_margin_px = 16

// The most room words take, before they are shown and can be measured: a card as wide as it
// grows, with a line said before, and a pill of its words at about 7 px a letter.
const open_w = 360
const open_h = 100
const before_h = 28
const pill_w_max = 220
const pill_h = 34
const pill_letter_px = 7.2
const pill_bare_px = 42

// The words said with nothing drawn take the top right of the screen, under the Chat button,
// at most this wide and down to here.
const strip_w = 360
const strip_bottom_px = 200

type Placed = {
  readonly key: number
  readonly ids: readonly string[]
  readonly open: boolean

  // Open, the last thing said of the drawing before, and the phrase being said; folded, the
  // first thing said of it.
  readonly before: string | null
  readonly row: Row | null

  // On the screen: where the thread is tied to the ink, and where it meets the words.
  readonly x: number
  readonly ink_y: number
  readonly words_y: number
  readonly above: boolean
}

// Pictures and frames are what is drawn on, not drawings: words may cover them, and a tap on one
// is a tap on the paper.
const drawing = (shape: TLShape) => shape.type !== 'image' && shape.type !== 'frame'

const words_of = (row: Row | null) => (row === null ? '' : row.firm + row.tail + row.quiet)

type Room = { readonly lead: number; readonly w: number; readonly h: number }
type Tied = { readonly ids: readonly string[]; readonly top: VecLike; readonly bottom: VecLike }

// Where a thread's words go: above its drawing, unless they would leave the screen or lie on
// another drawing or other words there and would not below it. They take that room.
function words_place(
  editor: Editor,
  { ids, top, bottom, room }: Tied & { readonly room: Room },
  drawn: readonly { readonly id: string; readonly box: Box }[],
  taken: Box[],
) {
  const zoom = editor.getZoomLevel()
  const words_at = (at: VecLike, up: boolean) => {
    const y = up ? at.y - (gap_px + room.h) / zoom : at.y + gap_px / zoom
    return new Box(at.x - room.lead / zoom, y, room.w / zoom, room.h / zoom)
  }
  const covers = (words: Box) =>
    taken.some((box) => box.collides(words)) ||
    drawn.some(({ id, box }) => !ids.includes(id) && box.collides(words))
  const top_y = editor.pageToViewport(top).y
  const bottom_y = editor.pageToViewport(bottom).y
  const room_above = top_y - gap_px - room.h >= top_clear_px
  const room_below = bottom_y + gap_px + room.h <= editor.getViewportScreenBounds().h - edge_px
  const fits_above = room_above && !covers(words_at(top, true))
  const fits_below = room_below && !covers(words_at(bottom, false))
  const above = fits_above || (!fits_below && (room_above || !room_below))
  taken.push(words_at(above ? top : bottom, above))
  return { above, tie: editor.pageToViewport(above ? top : bottom) }
}

// Each thread's words where they lie on no other drawing and no other words, nor on the words
// said with nothing drawn where those are shown: the words being said first, then the rest in
// the order they were said.
function threads_read(editor: Editor, take: TakeShown, chat_open: boolean): Placed[] {
  if (take.phase.get() === 'idle') return []

  const said = take.said.get()
  const hidden = take.hidden_phrases?.get()
  const visible_said = hidden?.size ? said.filter((item) => !hidden.has(item.n)) : said
  const phrases = talk_phrases(said, take.view_now())
  const now_n = said.length + 1
  const threads = threads_of([...visible_said, { n: now_n, ids: take.pending.get() }]).sort(
    (a, b) => Number(b.ns.includes(now_n)) - Number(a.ns.includes(now_n)),
  )
  const seen = editor.getViewportPageBounds()
  const drawn = editor
    .getCurrentPageRenderingShapesSorted()
    .filter(drawing)
    .flatMap((shape) => {
      const box = editor.getShapePageBounds(shape)
      return box === undefined ? [] : [{ id: shape.id as string, box }]
    })
  const placed: Placed[] = []
  const taken: Box[] = []

  if (!chat_open && strip_rows(take, editor).length > 0) {
    const zoom = editor.getZoomLevel()
    const right = seen.x + seen.w - edge_px / zoom
    taken.push(new Box(right - strip_w / zoom, seen.y, strip_w / zoom, strip_bottom_px / zoom))
  }

  for (const { ids, ns } of threads) {
    const points = outlines_of(editor, ids).flatMap((outline) => outline.points)

    if (points.length === 0) continue

    const page_box = Box.FromPoints(points)

    if (!seen.collides(page_box)) continue

    const top = points.reduce((best, point) => (point.y < best.y ? point : best))
    const bottom = points.reduce((best, point) => (point.y > best.y ? point : best))
    const open = ns.includes(now_n)
    const earlier = ns.filter((n) => n !== now_n)
    const first = earlier.map((n) => row_of(phrases[n - 1]!, false, '')).find((row) => row)
    const last = earlier.at(-1)
    const before_row = last === undefined ? null : row_of(phrases[last - 1]!, false, '')
    const before = open && before_row !== null ? words_of(before_row) : null
    const row = open ? now_row(take) : (first ?? null)
    const room = {
      lead: open ? lead_open_px : lead_pill_px,
      w: open ? open_w : Math.min(pill_w_max, pill_bare_px + pill_letter_px * words_of(row).length),
      h: open ? open_h + (before === null ? 0 : before_h) : pill_h,
    }
    const { above, tie } = words_place(editor, { ids, top, bottom, room }, drawn, taken)
    placed.push({
      key: ns[0]!,
      ids,
      open,
      before,
      row,
      x: tie.x,
      ink_y: tie.y,
      words_y: above ? tie.y - gap_px : tie.y + gap_px,
      above,
    })
  }

  // The words being said lie over any others.
  return placed.reverse()
}

// Words are tied to the ink near their start, and grow away from it; they are moved in only
// where they would leave the screen. The words being said never shrink back as the guess at
// them changes: the card is as wide as they have been, until the next phrase.
function use_kept_in_sight(layer: RefObject<HTMLDivElement | null>, now_n: number) {
  const kept = useRef({ n: 0, w: 0 })
  useLayoutEffect(() => {
    const element = layer.current

    if (element === null) return

    const width = element.clientWidth

    for (const card of element.querySelectorAll<HTMLElement>('.talk-thread')) {
      const open = card.dataset.open === 'true'

      if (!open || kept.current.n !== now_n) card.style.removeProperty('min-width')

      if (open && kept.current.n !== now_n) kept.current = { n: now_n, w: 0 }

      const w = card.offsetWidth

      if (open && w > kept.current.w) {
        kept.current.w = w
        card.style.minWidth = `${w}px`
      }

      const left = Number(card.dataset.x) - (open ? lead_open_px : lead_pill_px)
      const inside = Math.max(edge_px, Math.min(left, width - edge_px - w))
      card.style.translate = `${inside - left - (open ? lead_open_px : lead_pill_px)}px 0`
    }
  })
}

// What a tap at a point on the screen gives the words to: a thread's drawing, by its words or
// its ink; another drawing; or nothing, the paper.
function tapped_ids(
  editor: Editor,
  placed: readonly Placed[],
  layer: HTMLDivElement | null,
  at: VecLike,
): readonly string[] | null {
  for (const card of layer?.querySelectorAll<HTMLElement>('.talk-thread') ?? []) {
    const { left, top, width, height } = card.getBoundingClientRect()
    const inside = new Box(left, top, width, height).containsPoint(at)
    const ids = placed.find((thread) => String(thread.key) === card.dataset.key)?.ids

    if (inside && ids !== undefined) return ids
  }

  const point = editor.screenToPage(at)
  const near = tap_margin_px / editor.getZoomLevel()
  const options = { hitInside: false, margin: near, renderingOnly: true, filter: drawing }
  const shape = editor.getShapeAtPoint(point, options)

  if (shape === undefined) return null

  return placed.find(({ ids }) => ids.includes(shape.id))?.ids ?? [shape.id]
}

// The words said with nothing drawn, hung from the Chat button, as the eye finds them.
function on_strip(at: VecLike): boolean {
  const strip = document.querySelector('.talk-strip')

  if (strip === null) return false

  const { left, top, width, height } = strip.getBoundingClientRect()
  return new Box(left, top, width, height).containsPoint(at)
}

// Taps no tool takes, while a take runs or is paused. The hand that holds the Pencil touches the
// paper between strokes, and lets go of nothing.
function aims_listen(
  editor: Editor,
  take: TakeShown,
  aim: (ids: readonly string[]) => void,
  shown: () => readonly Placed[],
  layer: RefObject<HTMLDivElement | null>,
): () => void {
  let candidate: number | null = null
  let pen_at_ms = Number.NEGATIVE_INFINITY
  return contacts_listen({
    began: (contact) => {
      if (contact.type === 'pen') pen_at_ms = contact.at_ms

      candidate = contact_free(editor, contact) ? contact.serial : null
    },
    ended: ({ contact, tap, x, y }) => {
      if (contact.type === 'pen') pen_at_ms = performance.now()

      if (contact.serial !== candidate || !tap) return

      candidate = null
      const phase = take.phase.get()

      if (
        (phase !== 'running' && phase !== 'paused') ||
        take.mode?.get() === 'annotate' ||
        on_strip({ x, y })
      ) {
        return
      }

      const ids = tapped_ids(editor, shown(), layer.current, { x, y })
      const resting = contact.type === 'touch' && contact.at_ms - pen_at_ms < pencil_quiet_ms

      if (ids !== null) aim(ids)
      else if (!resting) aim([])
    },
  })
}

function Words({ row }: { row: Row | null }) {
  return (
    <p className="talk-thread__words">
      <span>
        {row?.firm}
        {row !== null && row.tail !== '' && <i>{row.tail}</i>}
        {row !== null && row.quiet !== '' && <small>{row.quiet}</small>}
      </span>
    </p>
  )
}

export function TalkThreads({ take }: { take: TakeShown }) {
  const editor = useEditor()
  const chat_open = useContext(TalkBoard)?.chat_open ?? false
  const placed = useValue(
    'talk threads',
    () => threads_read(editor, take, chat_open),
    [editor, take, chat_open],
  )
  const level = useValue('talk level', () => take.clock.get().level, [take])
  const running = useValue('talk running', () => take.phase.get() === 'running', [take])
  const now_n = useValue('talk now n', () => take.said.get().length + 1, [take])
  const layer = useRef<HTMLDivElement>(null)
  const shown = useRef(placed)
  shown.current = placed
  use_kept_in_sight(layer, now_n)
  useEffect(() => {
    const aim = take.aim

    if (aim !== undefined) return aims_listen(editor, take, aim, () => shown.current, layer)
  }, [editor, take])

  if (placed.length === 0) return null

  return (
    <div ref={layer} className="talk-threads" role="group" aria-label="Words by their drawings">
      <svg className="talk-threads__lines" aria-hidden="true" focusable="false">
        {placed.map((thread) => (
          <g key={thread.key} data-open={thread.open}>
            <path d={`M${thread.x} ${thread.words_y}L${thread.x} ${thread.ink_y}`} />
            <circle cx={thread.x} cy={thread.ink_y} r={thread.open ? 3.6 : 3.2} />
          </g>
        ))}
      </svg>
      {placed.map((thread) => (
        <div
          key={thread.key}
          className="talk-thread"
          data-key={thread.key}
          data-open={thread.open}
          data-x={thread.x}
          style={{
            left: thread.x,
            ...(thread.above
              ? { bottom: `calc(100% - ${thread.words_y}px)` }
              : { top: thread.words_y }),
          }}
        >
          <VoiceBars level={thread.open ? level : 0.55} quiet={thread.open && !running} />
          {thread.before !== null && <p className="talk-thread__before">{thread.before}</p>}
          <Words row={thread.row} />
        </div>
      ))}
    </div>
  )
}

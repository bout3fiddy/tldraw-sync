// The board's pages, a press away beside its name. The pill says which page is in front; on a
// board of one page it is the page icon alone. Pressed, it opens every page of the board: on an
// iPad in a box in the middle of the board, as a grid of pictures, and on a phone over the whole
// screen, as a list. "New page" comes first, then the newest page, down to the first. A page
// chosen comes to the front on this device only.
//
// The pill stands in the title's slot, where a drawing's views stand too, and never over what
// is drawn. The Pencil cannot draw through the box: a press outside it puts it away.

import {
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { PageRecordType, getIndexAbove, useValue, type Editor, type TLPageId } from 'tldraw'
import { assert } from '../shared/assert'
import {
  page_day,
  page_key,
  page_opening,
  pages_listed,
  pages_max,
  type PageListed,
} from './board_pages'
import { icon_close, icon_pages, icon_plus_page } from './icons'
import { PageThumbs, type Shots } from './page_thumbs'
import { camera_fit } from './surface_fit'
import { TitleSlotContext } from './title_slot'
import { use_media } from './use_media'

type Store = Pick<Storage, 'getItem' | 'setItem'>

const narrow_query = '(max-width: 720px)'

function kept_page(storage: () => Store | null, session: string): string | null {
  try {
    return storage()?.getItem(page_key(session)) ?? null
  } catch {
    return null
  }
}

// A board opens on the page this device was last on, or on its newest page. Installed before
// the kept camera, which belongs to that page.
export function page_opening_install(
  editor: Editor,
  session: string,
  started_ms: number | null,
  storage: () => Store | null = () => window.localStorage,
): () => void {
  const listed = pages_listed(editor.getPages(), started_ms)
  const opening = page_opening(listed, kept_page(storage, session)) as TLPageId

  if (opening !== editor.getCurrentPageId()) editor.setCurrentPage(opening)

  // Kept as the page in front changes, by a press here or because it went from under us.
  let held = editor.getCurrentPageId() as string
  return editor.store.listen(
    () => {
      const now = editor.getCurrentPageId()

      if (now === held) return

      held = now

      try {
        storage()?.setItem(page_key(session), now)
      } catch {
        // A full or closed store keeps nothing: the board opens next on its newest page.
      }
    },
    { scope: 'session' },
  )
}

type Props = {
  editor: Editor
  title: string
  started_ms: number | null
}

export function BoardPages({ editor, title, started_ms }: Props) {
  const slot = useContext(TitleSlotContext)
  const [open, open_set] = useState(false)
  const pill = useRef<HTMLButtonElement>(null)
  const pages = useValue('board pages', () => editor.getPages(), [editor])
  const current = useValue('page in front', () => editor.getCurrentPageId(), [editor])
  const listed = useMemo(() => pages_listed(pages, started_ms), [pages, started_ms])
  const here = listed.find((page) => page.id === current) ?? listed.at(-1)!
  const many = listed.length > 1
  const dialog = useId()
  const close = (back = true) => {
    open_set(false)

    if (back) window.requestAnimationFrame(() => pill.current?.focus({ preventScroll: true }))
  }

  const stone = (
    <div className="pages-pill" data-open={open}>
      <button
        ref={pill}
        type="button"
        className="pages-pill__button"
        aria-label={many ? `Pages, page ${here.number} of ${listed.length}` : 'Pages'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialog : undefined}
        title="Pages"
        onClick={() => (open ? close() : open_set(true))}
      >
        {icon_pages}
        {many && <span className="pages-pill__number">{here.number}</span>}
      </button>
    </div>
  )

  return (
    <>
      {slot !== null && createPortal(stone, slot)}
      {open && (
        <PagesOpen
          id={dialog}
          editor={editor}
          title={title}
          listed={listed}
          current={current}
          close={close}
        />
      )}
    </>
  )
}

type OpenProps = {
  id: string
  editor: Editor
  title: string
  listed: readonly PageListed[]
  current: string
  close: (back?: boolean) => void
}

function PagesOpen({ id, editor, title, listed, current, close }: OpenProps) {
  const whole = use_media(narrow_query)
  const shots = use_shots(editor, listed.length)
  const first = useRef<HTMLButtonElement>(null)
  const now_ms = useMemo(() => Date.now(), [])
  const newest_first = [...listed].reverse()

  // A day is said once, on the newest page of it, as the chat says it once over its messages.
  const days = newest_first.map((page) => page_day(page.started_ms, now_ms, whole))
  const full = listed.length >= pages_max

  useEffect(() => {
    first.current?.focus({ preventScroll: true })
  }, [])

  const go = (page: string) => {
    page_front(editor, page as TLPageId)
    close()
  }
  const turn = () => {
    if (full) return

    page_new(editor, listed)
    close()
  }
  const keys = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return

    event.stopPropagation()
    close()
  }
  const count = `${listed.length} ${listed.length === 1 ? 'page' : 'pages'}`

  return createPortal(
    <div className="pages" data-whole={whole} onKeyDown={keys}>
      {!whole && <div className="pages__scrim" onPointerDown={() => close(false)} />}
      <div className="pages__box" id={id} role="dialog" aria-modal="true" aria-label="Pages">
        <PagesHead whole={whole} title={title} count={count} first={first} close={close} />
        <div className="pages__scroll">
          <ul className="pages__items" role="list">
            <li>
              <PageNew full={full} turn={turn} />
            </li>
            {newest_first.map((page, n) => (
              <li key={page.id}>
                <PageItem
                  page={page}
                  day={days[n]!}
                  day_shown={n === 0 || days[n] !== days[n - 1]}
                  here={page.id === current}
                  shot={shots.get(page.id)}
                  whole={whole}
                  press={() => (page.id === current ? close() : go(page.id))}
                />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>,
    document.body,
  )
}

type HeadProps = {
  whole: boolean
  title: string
  count: string
  first: RefObject<HTMLButtonElement>
  close: (back?: boolean) => void
}

// On a phone the close is a stone at the top left, as a whole-screen view has, beside the
// board's name. In the box it is at the top right, across from the count.
function PagesHead({ whole, title, count, first, close }: HeadProps) {
  const closer = (
    <button
      ref={first}
      type="button"
      className="pages__close"
      aria-label="Close pages"
      onClick={() => close()}
    >
      {icon_close}
    </button>
  )

  if (!whole) {
    return (
      <div className="pages__head">
        <span className="pages__count">{count}</span>
        {closer}
      </div>
    )
  }

  return (
    <div className="pages__head">
      <span className="pages__stone">{closer}</span>
      <span className="pages__title">
        <span className="pages__name">{title}</span>
        <span className="pages__count">{count}</span>
      </span>
    </div>
  )
}

function PageNew({ full, turn }: { full: boolean; turn: () => void }) {
  return (
    <button type="button" className="pages__item pages__item--new" disabled={full} onClick={turn}>
      <span className="pages__shot">{icon_plus_page}</span>
      <span className="pages__words">
        <span className="pages__lead">New page</span>
        {full && <span className="pages__more">A board holds {pages_max}</span>}
      </span>
    </button>
  )
}

type ItemProps = {
  page: PageListed
  day: string | null
  day_shown: boolean
  here: boolean
  shot: string | null | undefined
  whole: boolean
  press: () => void
}

function PageItem({ page, day, day_shown, here, shot, whole, press }: ItemProps) {
  const said = [`Page ${page.number}`, day, here ? 'you are here' : null]
  const below = [day_shown ? day : null, here ? 'you are here' : null].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      className="pages__item"
      data-here={here}
      aria-current={here ? 'page' : undefined}
      aria-label={said.filter(Boolean).join(', ')}
      onClick={press}
    >
      <span className="pages__shot">{shot && <img src={shot} alt="" draggable={false} />}</span>
      {whole ? (
        <span className="pages__words">
          <span className="pages__lead">Page {page.number}</span>
          {below !== '' && (
            <span className="pages__more">{below.charAt(0).toUpperCase() + below.slice(1)}</span>
          )}
        </span>
      ) : (
        <span className="pages__words">
          <span className="pages__number">{page.number}</span>
          {day_shown && day !== null && <span className="pages__day">{day}</span>}
        </span>
      )}
    </button>
  )
}

// The pictures of the pages, drawn while the list is open and kept while the board is.
function use_shots(editor: Editor, count: number): Shots {
  const thumbs = useMemo(() => thumbs_for(editor), [editor])
  const shots = useValue('page shots', () => thumbs.shots.get(), [thumbs])
  useEffect(() => {
    void thumbs.refresh()
  }, [thumbs, count])
  return shots
}

// One drawer of pictures per canvas, for as long as the canvas lasts.
const drawers = new WeakMap<Editor, PageThumbs>()

function thumbs_for(editor: Editor): PageThumbs {
  const held = drawers.get(editor)

  if (held) return held

  const made = new PageThumbs(editor)
  drawers.set(editor, made)
  editor.on('dispose', () => made.dispose())
  return made
}

// The page comes to the front. One this device has never looked at shows its whole drawing.
function page_front(editor: Editor, page: TLPageId) {
  assert(editor.getPage(page) !== undefined, 'a page chosen is a page of the board')
  editor.setCurrentPage(page)
  const camera = editor.getCamera()
  const untouched = camera.x === 0 && camera.y === 0 && camera.z === 1
  const box = editor.getCurrentPageBounds()

  if (untouched && box) camera_fit(editor, box)
}

// A blank page on top of the others, started today, and in front here. Turning the page is not
// a change to the drawing that Undo takes back.
function page_new(editor: Editor, listed: readonly PageListed[]) {
  const top = editor.getPages().reduce((a, b) => (a.index > b.index ? a : b))
  const id = PageRecordType.createId()
  editor.run(
    () => {
      editor.createPage({
        id,
        name: `Page ${listed.length + 1}`,
        index: getIndexAbove(top.index),
        meta: { started_ms: Date.now() },
      })
    },
    { history: 'ignore' },
  )
  assert(editor.getPage(id) !== undefined, 'a new page is made')
  editor.setCurrentPage(id)
}

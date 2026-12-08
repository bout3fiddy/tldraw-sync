// The board's pages, a press away beside its name. The pill says which page is in front; on a
// board of one page it is the page icon alone. Pressed, it opens every page of the board: on an
// iPad in a box in the middle of the board, as a grid of pictures, and on a phone over the whole
// screen, as a list. "New page" comes first, then the newest page, down to the first. A page
// chosen comes to the front on this device only.
//
// A page may be named, and its name is the board's: every screen, and every agent, sees it.
// The page in front is renamed by pressing its name; an agent names the pages it makes.
//
// The pill stands in the title's slot, where a drawing's views stand too, and never over what
// is drawn. The Pencil cannot draw through the box: a press outside it puts it away.
//
// On a canvas that cannot be drawn on, the Mac's, the pages are only turned: none is made or
// named there.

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
  page_title,
  pages_listed,
  type PageListed,
} from './board_pages'
import { page_name_clean, page_name_length_max, pages_max } from '../shared/page_name'
import { icon_close, icon_pages, icon_plus_page, icon_rename_small } from './icons'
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

  // Told when a page is chosen here by hand, after it has come to the front.
  onTurn?: () => void
}

export function BoardPages({ editor, title, started_ms, onTurn }: Props) {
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
        aria-label={pill_said(here, listed.length)}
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
          onTurn={onTurn}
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
  onTurn?: () => void
}

function PagesOpen({ id, editor, title, listed, current, close, onTurn }: OpenProps) {
  const whole = use_media(narrow_query)
  const editable = useValue('pages editable', () => !editor.getIsReadonly(), [editor])
  const shots = use_shots(editor, listed.length)
  const first = useRef<HTMLButtonElement>(null)
  const now_ms = useMemo(() => Date.now(), [])
  const newest_first = [...listed].reverse()

  const { days, days_shown } = days_said(newest_first, now_ms, whole)
  const full = listed.length >= pages_max

  useEffect(() => {
    first.current?.focus({ preventScroll: true })
  }, [])

  const go = (page: string) => {
    page_front(editor, page as TLPageId)
    onTurn?.()
    close()
  }
  const turn = () => {
    if (full || !editable) return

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
            {editable && (
              <li>
                <PageNew full={full} turn={turn} />
              </li>
            )}
            {newest_first.map((page, n) => (
              <li key={page.id}>
                <PageItem
                  page={page}
                  day={days[n]!}
                  day_shown={days_shown[n]!}
                  here={page.id === current}
                  shot={shots.get(page.id)}
                  whole={whole}
                  press={() => (page.id === current ? close() : go(page.id))}
                  rename={editable ? (name) => page_rename(editor, page, name) : null}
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

// A day is said once, on the newest page of it that says days, as the chat says it once over
// its messages. In the grid a named page says its name instead.
function days_said(newest_first: readonly PageListed[], now_ms: number, whole: boolean) {
  const days = newest_first.map((page) => page_day(page.started_ms, now_ms, whole))
  let said: string | null = null
  const days_shown = newest_first.map((page, n) => {
    const shown = (whole || page.name === null) && days[n] !== said
    said = shown ? days[n]! : said
    return shown
  })
  assert(days_shown.length === days.length, 'each page is dated or not')
  return { days, days_shown }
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

  // Null where pages are not named.
  rename: ((name: string | null) => void) | null
}

// A page, its picture and what it is called. The page in front has its picture and its name
// apart: the picture puts the pages away, and the name, pressed, is typed over.
function PageItem({ page, day, day_shown, here, shot, whole, press, rename }: ItemProps) {
  const [naming, naming_set] = useState(false)
  const words = useRef<HTMLButtonElement>(null)
  const title = page_title(page)
  const numbered = page.name === null ? null : `page ${page.number}`
  const said = [title, numbered, day, here ? 'you are here' : null].filter(Boolean).join(', ')
  const picture = (
    <span className="pages__shot">{shot && <img src={shot} alt="" draggable={false} />}</span>
  )

  if (!here || rename === null) {
    return (
      <button
        type="button"
        className="pages__item"
        data-here={here}
        aria-current={here ? 'page' : undefined}
        aria-label={said}
        onClick={press}
      >
        {picture}
        <PageWords page={page} day={day} day_shown={day_shown} here={here} whole={whole} />
      </button>
    )
  }

  const named = () => {
    naming_set(false)
    window.requestAnimationFrame(() => words.current?.focus({ preventScroll: true }))
  }

  return (
    <div className="pages__item" data-here="true">
      <button
        type="button"
        className="pages__front"
        aria-current="page"
        aria-label={said}
        onClick={press}
      >
        {picture}
      </button>
      {naming ? (
        <PageNaming
          page={page}
          done={(name) => {
            rename(name)
            named()
          }}
          cancel={named}
        />
      ) : (
        <button
          ref={words}
          type="button"
          className="pages__rename"
          aria-label={page.name === null ? `Name ${title}` : `Rename ${title}`}
          onClick={() => naming_set(true)}
        >
          <PageWords page={page} day={day} day_shown={day_shown} here whole={whole} pencil />
        </button>
      )}
    </div>
  )
}

type WordsProps = {
  page: PageListed
  day: string | null
  day_shown: boolean
  here: boolean
  whole: boolean
  pencil?: boolean
}

// In the grid, the page's number and its name, or the day it was started. In the list, its
// name over its number, day and whether it is in front. A page that can be named shows a
// pencil while it is in front.
function PageWords({ page, day, day_shown, here, whole, pencil: named }: WordsProps) {
  const pencil = named === true && <span className="pages__pencil">{icon_rename_small}</span>

  if (!whole) {
    return (
      <span className="pages__words">
        <span className="pages__number">{page.number}</span>
        {page.name !== null && <span className="pages__called">{page.name}</span>}
        {page.name === null && day_shown && day !== null && (
          <span className="pages__day">{day}</span>
        )}
        {pencil}
      </span>
    )
  }

  const numbered = page.name === null ? null : `Page ${page.number}`
  const below = [numbered, day_shown ? day : null, here ? 'you are here' : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <span className="pages__words">
      <span className="pages__lead">
        <span className="pages__title-text">{page_title(page)}</span>
        {pencil}
      </span>
      {below !== '' && (
        <span className="pages__more">{below.charAt(0).toUpperCase() + below.slice(1)}</span>
      )}
    </span>
  )
}

type NamingProps = {
  page: PageListed
  done: (name: string | null) => void
  cancel: () => void
}

// The name typed where it stands. Return or leaving the field keeps it, and so does putting
// the pages away; Escape keeps the name it had. A name left empty is the page's number again.
function PageNaming({ page, done, cancel }: NamingProps) {
  const [draft, draft_set] = useState(page.name ?? '')
  const finished = useRef(false)
  const latest = useRef({ draft, done })
  latest.current = { draft, done }
  const finish = (keep: boolean) => {
    if (finished.current) return

    finished.current = true

    if (keep) done(page_name_clean(draft))
    else cancel()
  }

  // Put away mid-word, by a press outside the box, the name is kept as typed.
  useEffect(
    () => () => {
      if (finished.current) return

      finished.current = true
      latest.current.done(page_name_clean(latest.current.draft))
    },
    [],
  )

  return (
    <form
      className="pages__naming"
      onSubmit={(event) => {
        event.preventDefault()
        finish(true)
      }}
    >
      <input
        className="pages__input"
        aria-label={`Name of page ${page.number}`}
        value={draft}
        maxLength={page_name_length_max}
        autoFocus
        enterKeyHint="done"
        placeholder={`Page ${page.number}`}
        onChange={(event) => draft_set(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return

          event.stopPropagation()
          finish(false)
        }}
      />
    </form>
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

// What the pill says to a screen reader: the page in front, by its number and its name.
function pill_said(here: PageListed, count: number): string {
  if (count < 2) return 'Pages'

  const named = here.name === null ? '' : `, ${here.name}`
  return `Pages, page ${here.number} of ${count}${named}`
}

// A name for every screen. Named nothing, the page is called by its number again. Naming is not
// a change to the drawing that Undo takes back.
function page_rename(editor: Editor, page: PageListed, name: string | null) {
  if (name === page.name) return

  const kept = name ?? `Page ${page.number}`
  assert(editor.getPage(page.id as TLPageId) !== undefined, 'a page named is a page of the board')
  editor.run(() => editor.updatePage({ id: page.id as TLPageId, name: kept }), {
    history: 'ignore',
  })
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

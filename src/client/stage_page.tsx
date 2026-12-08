// The Mac follows the whole board until the viewer navigates, or turns to a page of their own.
// Nothing can be drawn on or taken. The QR sheet opens only when the viewer asks for it.

import { BoardPages } from './board_pages_view'
import { BoardScripts } from './board_scripts'
import { ScriptsLayer } from './scripts_layer'
import { use_steady_online } from './steady_online'
import { AgentMarks } from './agent_marks'
import { AgentMarksLayer } from './agent_marks_layer'
import { PlaceGo, PlaceWash, use_place_go } from './place_go'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { atom, useValue, type Atom, type Editor } from 'tldraw'
import { board_query } from '../shared/board_session'
import { header_board_stage } from '../shared/whiteboard'
import { path_pairing } from '../shared/constants'
import { use_board_store } from './board_store'
import { ChatButton, ChatDrawer, use_chat_open } from './chat_drawer'
import { TalkBoard } from './talk_board'
import { TakeWatch, TakeWatched } from './talk_watch'
import { ChatPane } from './chat_pane'
import { use_board_chat } from './chat_state'
import { use_linked } from './use_linked'
import { assert } from '../shared/assert'
import { icon_close_small, icon_pair, icon_recenter } from './icons'
import { Notice } from './notice'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { stage_mount } from './stage_mount'
import { OpenFailure, StageOpening, StagePreview, use_stage_preview } from './stage_preview'
import { Surface } from './surface'

type Pairing = { url: string; modules: string[] }
const offline_notice = 'The board has stopped. Start it again with “tldraw-sync start”.'

// The sketch canvas stays mounted while the chat is open: it renders the image agents fetch.
// The stage reads and sends chat as the iPad does, by the board's link alone.
type StageProps = { session: string; title: string; started_ms: number | null }

export function StagePage(props: StageProps) {
  const [problem, set_problem] = useState('')

  if (problem) return <OpenFailure text={problem} />

  return <StageSession {...props} failed={set_problem} />
}

type SessionProps = StageProps & { failed: (text: string) => void }

function StageSession({ session, title, started_ms, failed }: SessionProps) {
  const board = use_board_store('stage', session)
  const [chat_open, chat_open_set] = use_chat_open('stage')
  const linked = use_linked(session)
  const following = useMemo(() => atom('stage following', true), [])

  // On a native board, the view of its drawing chosen on this Mac.
  const views = useMemo(() => new NativeViewChoice(), [session])
  const image_hash = useRef<string>()
  const [editor, mount] = use_stage_editor(session, following, views, image_hash)
  const preview = use_stage_preview(session, editor, image_hash, failed)

  const synced = board.status === 'synced-remote'
  const online = use_steady_online(synced && board.connectionStatus !== 'offline') && synced
  const talk = use_board_chat({ session, linked, online, editor, viewing: chat_open })
  const marks = useMemo(() => new AgentMarks(session), [session])
  const scripts = useMemo(() => new BoardScripts(session, 'stage', views), [session, views])
  const watch = useMemo(() => new TakeWatch(session), [session])
  useEffect(
    () => marks.read(talk.chat.items, talk.chat.messages, talk.chat.agents ?? []),
    [marks, talk.chat],
  )
  const go = use_stage_go(editor, following, chat_open, chat_open_set)

  if (board.status === 'loading') return <StageOpening url={preview} failed={failed} />

  if (board.status === 'error') {
    return <OpenFailure text="Could not connect. Check that the board is running on the Mac." />
  }

  // The words of the take being recorded on the iPad are shown over the canvas, as there.
  return (
    <main className="board board--stage" data-linked={linked} data-chat={chat_open}>
      <TalkBoard.Provider value={{ session, editor, take: null, chat_open }}>
        <Surface
          store={board.store}
          initial_tool="hand"
          onMount={mount}
          visibility={scripts.visibility}
        >
          <NativeViews choice={views} />
          <TakeWatched watch={watch} />
          <AgentMarksLayer store={marks} />
          <PlaceWash />
          <ScriptsLayer store={scripts} />
        </Surface>
        {preview && <StagePreview url={preview} />}
        <StagePages editor={editor} title={title} started_ms={started_ms} following={following} />
        <div className="corner">
          <StageFit following={following} editor={editor} />
          <StagePair key={session} session={session} />
          <ChatButton open={chat_open} {...talk} onToggle={() => chat_open_set(!chat_open)} />
        </div>
        <ChatDrawer role="stage" open={chat_open} onClose={() => chat_open_set(false)}>
          <PlaceGo.Provider value={go}>
            <ChatPane
              role="stage"
              title={title}
              linked={linked}
              online={online}
              {...talk}
              onOpenCanvas={() => chat_open_set(false)}
            />
          </PlaceGo.Provider>
        </ChatDrawer>
      </TalkBoard.Provider>
      {board.connectionStatus === 'offline' && <Notice floating text={offline_notice} />}
    </main>
  )
}

// A place gone to from the chat is where someone at the Mac chose to look: the frame is
// theirs from then, as when they move it by hand.
function use_stage_go(
  editor: Editor | null,
  following: Atom<boolean>,
  chat_open: boolean,
  chat_open_set: (open: boolean) => void,
) {
  const chat_close = useCallback(() => chat_open_set(false), [chat_open_set])
  const let_go = useCallback(() => following.set(false), [following])
  return use_place_go(editor, chat_open, chat_close, let_go)
}

type PagesProps = {
  editor: Editor | null
  title: string
  started_ms: number | null
  following: Atom<boolean>
}

// The Mac turns its own pages. A page turned to by hand lets go of following the board, as a
// frame moved by hand does; recentring goes back to the page being drawn on.
function StagePages({ editor, title, started_ms, following }: PagesProps) {
  if (editor === null) return null

  const turned = () => following.set(false)
  return <BoardPages editor={editor} title={title} started_ms={started_ms} onTurn={turned} />
}

function StageFit({ following, editor }: { following: Atom<boolean>; editor: Editor | null }) {
  const follows_board = useValue(following)

  if (follows_board) return null

  const resume = () => {
    following.set(true)
    editor?.focus()
  }
  return (
    <div className="pair__frame">
      <button
        type="button"
        className="pair__button"
        title="Recenter board"
        aria-label="Recenter board"
        onClick={resume}
      >
        {icon_recenter}
      </button>
    </div>
  )
}

// The stage editor renders the image for a separately requested whole-board fetch.
function use_stage_editor(
  session: string,
  following: Atom<boolean>,
  views: NativeViewChoice,
  image_hash: { readonly current: string | undefined },
): [Editor | null, (editor: Editor) => () => void] {
  const [editor, editor_set] = useState<Editor | null>(null)
  const mount = useCallback(
    (value: Editor) => {
      editor_set(value)
      const stop = stage_mount(value, session, following, views, image_hash.current)
      return () => {
        stop()
        editor_set(null)
      }
    },
    [session, following, views, image_hash],
  )
  return [editor, mount]
}

const pair_sheet_id = 'stage-pair'

// Opening this board on an iPad: one instrument at the top right, beside Chat. Pressed, it
// shows the board's draw link as a QR on a sheet under it; pressed again, Close, or Escape puts
// the sheet away. The QR is the plain link: scanning it grants nothing a typed link does not.
// The sheet says what to do with the code and never spells the address out.
function StagePair({ session }: { session: string }) {
  const [open, open_set] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return

    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(root.current!)) open_set(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  const key_down = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !open) return

    event.preventDefault()
    trigger.current?.focus()
    open_set(false)
  }
  return (
    <div
      ref={root}
      className="pair"
      onKeyDown={key_down}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) open_set(false)
      }}
    >
      <div className="pair__frame">
        <button
          type="button"
          className="pair__button"
          ref={trigger}
          title="Open on phone or iPad"
          aria-label="Open on phone or iPad"
          aria-expanded={open}
          aria-controls={pair_sheet_id}
          onClick={(event) => {
            event.currentTarget.focus()
            open_set(!open)
          }}
        >
          {icon_pair}
        </button>
      </div>
      {open && <PairSheet session={session} onClose={() => open_set(false)} />}
    </div>
  )
}

function PairSheet({ session, onClose }: { session: string; onClose: () => void }) {
  const pairing = use_pairing(session)

  return (
    <aside
      id={pair_sheet_id}
      className="pair__sheet"
      aria-label="Open on phone or iPad"
      tabIndex={-1}
    >
      <div className="pair__tile">
        {pairing ? (
          <QrCode modules={pairing.modules} />
        ) : (
          <p className="pair__status">
            {pairing === undefined
              ? 'Loading QR code…'
              : 'Could not load the code. Close and reopen to retry.'}
          </p>
        )}
      </div>
      <div className="pair__words">
        <header className="pair__head">
          <h2 className="pair__title">Open on phone or iPad</h2>
          <button type="button" className="pair__close" aria-label="Close" onClick={onClose}>
            {icon_close_small}
          </button>
        </header>
        <p className="pair__how">Point its camera at the code.</p>
        <p className="pair__only">For your own devices: it opens every board</p>
      </div>
    </aside>
  )
}

// Each board has a QR code of its own, which leads the iPad to that board's draw page.
function use_pairing(session: string): Pairing | null | undefined {
  const [pairing, pairing_set] = useState<Pairing | null>()
  useEffect(() => {
    const controller = new AbortController()
    const headers = { [header_board_stage]: 'browser-qr' }
    const init = { headers, cache: 'no-store', signal: controller.signal } as const
    fetch(`${path_pairing}?${board_query(session)}`, init)
      .then((response) => (response.ok ? (response.json() as Promise<Pairing>) : null))
      .then((loaded) => {
        if (!controller.signal.aborted) pairing_set(loaded)
      })
      .catch(() => {
        if (!controller.signal.aborted) pairing_set(null)
      })
    return () => controller.abort()
  }, [session])
  return pairing
}

// One path for all dark modules. Crisp edges keep the squares exact, which scanners need.
// The code is drawn soft: each module a rounded dot, each of the three finders a rounded ring
// round a rounded eye. Dots stay on the grid and fill most of their cell, so it still scans.
const qr_quiet = 4
const qr_finder = 7

function QrCode({ modules }: { modules: string[] }) {
  const count = modules.length
  const size = count + qr_quiet * 2
  assert(count >= 21, 'a QR code is at least twenty-one modules wide')
  assert(modules.every((row) => row.length === count), 'a QR code is square')
  const finders = [
    [0, 0],
    [count - qr_finder, 0],
    [0, count - qr_finder],
  ] as const
  const in_finder = (x: number, y: number) =>
    finders.some(([fx, fy]) => x >= fx && x < fx + qr_finder && y >= fy && y < fy + qr_finder)
  let dots = ''
  modules.forEach((row, y) => {
    for (let x = 0; x < count; x += 1) {
      if (row[x] === '1' && !in_finder(x, y)) dots += qr_dot(x + qr_quiet, y + qr_quiet)
    }
  })
  return (
    <svg className="guide__code" viewBox={`0 0 ${size} ${size}`} role="img">
      <title>QR code for the draw page</title>
      <path d={dots} fill="currentColor" />
      {finders.map(([x, y]) => (
        <g key={`${x} ${y}`} transform={`translate(${x + qr_quiet} ${y + qr_quiet})`}>
          <rect x={0.5} y={0.5} width={6} height={6} rx={1.7} {...qr_ring} />
          <rect x={2} y={2} width={3} height={3} rx={0.9} fill="currentColor" />
        </g>
      ))}
    </svg>
  )
}

const qr_ring = { fill: 'none', stroke: 'currentColor', strokeWidth: 1 } as const

// One module: a square of 0.92 with corners rounded by 0.3, in the middle of its cell.
function qr_dot(x: number, y: number): string {
  const [inset, r] = [0.04, 0.3]
  const side = 1 - inset * 2 - r * 2
  assert(side > 0, 'a dot has straight sides between its corners')
  assert(x >= qr_quiet && y >= qr_quiet, 'a dot lies inside the quiet zone')
  const arc = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`
  const [top, right] = [`h${side}${arc(r, r)}`, `v${side}${arc(-r, r)}`]
  const [bottom, left] = [`h${-side}${arc(-r, -r)}`, `v${-side}${arc(r, -r)}`]
  return `M${x + inset + r} ${y + inset}${top}${right}${bottom}${left}z`
}

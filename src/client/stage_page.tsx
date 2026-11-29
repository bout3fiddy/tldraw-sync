// The Mac follows the whole board until the viewer navigates. Nothing can be drawn on or taken.
// The pairing sheet opens only when the viewer asks for it.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { atom, useValue, type Atom, type Editor } from 'tldraw'
import { board_query } from '../shared/board_session'
import { page_write } from './page_generation'
import { path_pairing } from '../shared/constants'
import { use_board_store } from './board_store'
import { ChatButton, ChatDrawer, use_chat_open } from './chat_drawer'
import { ChatPane } from './chat_pane'
import { use_board_chat, use_stage_token } from './chat_state'
import { use_linked } from './use_linked'
import { icon_pair, icon_recenter } from './icons'
import { Notice } from './notice'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { StageTakeover } from './stage_takeover'
import { stage_mount } from './stage_mount'
import { Surface } from './surface'

type Pairing = { modules: string[]; enrolling?: boolean }
const offline_notice = 'The board has stopped. Start it again with “tldraw-sync start”.'

// The sketch canvas stays mounted while the chat is open: it renders the image agents fetch.
// Chat uses the same board pairing as the iPad.
export function StagePage({ session, title }: { session: string; title: string }) {
  const board = use_board_store('stage', session)
  const [chat_open, chat_open_set] = use_chat_open('stage')
  const linked = use_linked(session)
  const following = useMemo(() => atom('stage following', true), [])

  // On a native board, the view of its drawing chosen on this Mac.
  const views = useMemo(() => new NativeViewChoice(), [session])
  const [editor, mount] = use_stage_editor(session, following, views)

  const token = use_stage_token(session, linked)
  const online = board.status === 'synced-remote' && board.connectionStatus !== 'offline'
  const talk = use_board_chat({ session, token, linked, online, editor, viewing: chat_open })

  if (board.status === 'loading') return <Notice text="Opening the board" />

  if (board.status === 'error') {
    const text = 'The board is not answering. Start it with “tldraw-sync start”, then reload.'
    return <Notice text={text} />
  }

  return (
    <main className="board board--stage" data-linked={linked} data-chat={chat_open}>
      <Surface store={board.store} onMount={mount} visibility={views.visibility}>
        <NativeViews choice={views} />
      </Surface>
      <div className="corner">
        <StageTakeover session={session} />
        <StageFit following={following} editor={editor} />
        <StagePair key={session} session={session} />
        <ChatButton
          open={chat_open}
          unread={talk.unread}
          onToggle={() => chat_open_set(!chat_open)}
        />
      </div>
      <ChatDrawer role="stage" open={chat_open} onClose={() => chat_open_set(false)}>
        <ChatPane
          role="stage"
          title={title}
          linked={linked}
          online={online}
          paired={token !== null}
          {...talk}
          onOpenCanvas={() => chat_open_set(false)}
        />
      </ChatDrawer>
      {board.connectionStatus === 'offline' && <Notice floating text={offline_notice} />}
    </main>
  )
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

// The stage's own sketch editor: it renders the image agents fetch, and is read when the
// sketch is added to a message sent from the Mac.
function use_stage_editor(
  session: string,
  following: Atom<boolean>,
  views: NativeViewChoice,
): [Editor | null, (editor: Editor) => () => void] {
  const [editor, editor_set] = useState<Editor | null>(null)
  const mount = useCallback(
    (value: Editor) => {
      editor_set(value)
      const stop = stage_mount(value, session, following, views)
      return () => {
        stop()
        editor_set(null)
      }
    },
    [session, following, views],
  )
  return [editor, mount]
}

const pair_sheet_id = 'stage-pair'

// Pairing an iPad with a linked board: one instrument at the top right, beside Chat. Pressed,
// it shows the stage's QR on a sheet under it; pressed again, or Escape, puts the sheet away.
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
          title="Pair iPad with this Mac"
          aria-label="Pair iPad with this Mac"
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
      {open && <PairSheet session={session} />}
    </div>
  )
}

function PairSheet({ session }: { session: string }) {
  const pairing = use_pairing(session)

  return (
    <aside id={pair_sheet_id} className="pair__sheet" aria-label="Pair iPad" tabIndex={-1}>
      {pairing ? (
        <>
          <QrCode modules={pairing.modules} />
          {pairing.enrolling && (
            <p className="pair__status">Pair this browser with all linked boards on this Mac.</p>
          )}
        </>
      ) : (
        <p className="pair__status">
          {pairing === undefined
            ? 'Loading pairing code…'
            : 'Could not load the code. Close and reopen to retry.'}
        </p>
      )}
    </aside>
  )
}

// Each board has a QR code of its own, which leads the iPad to that board.
function use_pairing(session: string): Pairing | null | undefined {
  const [pairing, pairing_set] = useState<Pairing | null>()
  useEffect(() => {
    const controller = new AbortController()
    const headers = { 'x-board-stage': 'browser-qr' }
    page_write(`${path_pairing}?${board_query(session)}`, { headers, signal: controller.signal })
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
function QrCode({ modules }: { modules: string[] }) {
  const quiet = 4
  const size = modules.length + quiet * 2
  let path = ''
  modules.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (row[x] === '1') path += `M${x + quiet} ${y + quiet}h1v1h-1z`
    }
  })
  return (
    <svg
      className="guide__code"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
    >
      <title>QR code for the draw page</title>
      <path d={path} fill="currentColor" />
    </svg>
  )
}

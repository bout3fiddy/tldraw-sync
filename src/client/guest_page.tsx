// What a guest sees. At the door: the board's name, who invites them, one field for their name,
// and the landing page's cast to play with while they wait. Let in: the board, with a bar that
// says they are a guest, and the people's chat, drawn as the board's chat is. Words for an agent
// go from the same chat, to the owner first. The approved Paper design "Redesign, gently
// rounded (12 Dec)".

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { DefaultColorStyle, DefaultSizeStyle, type Editor } from 'tldraw'
import {
  person_name_length_max,
  shape_guest_stamp,
  type GuestDraftView,
  type PeopleMessage,
} from '../shared/multiplayer'
import { use_board_store } from './board_store'
import { Button } from './button'
import { Cast } from './cast'
import { icon_go, icon_unseen } from './icons'
import {
  guest_knock_poll,
  guest_knock_send,
  invite_info_fetch,
  use_board_multiplayer,
} from './multiplayer_data'
import { PersonDisc } from './multiplayer_owner'
import { ChatButton, ChatDrawer } from './chat_drawer'
import { Notice } from './notice'
import { pencil_tools } from './pencil_selection'
import { PeopleComposer, PeopleThread, type PeopleLine } from './people_chat'
import { Surface } from './surface'
import { ToolStrip } from './tool_strip'
import './multiplayer.css'

const guest_name_key = 'tldraw-sync.guest-name'

function use_knock_state(code: string) {
  const [info, set_info] = useState<{ board_name: string; owner_name: string } | null>(null)
  const [missing, set_missing] = useState(false)
  const [knock, set_knock] = useState<{ id: string; secret: string } | null>(null)
  const [status, set_status] = useState<'idle' | 'waiting' | 'denied'>('idle')

  useEffect(() => {
    let alive = true
    void invite_info_fetch(code).then((found) => {
      if (!alive) return
      if (found === null) set_missing(true)
      else set_info({ board_name: found.board_name, owner_name: found.owner_name })
    })
    return () => {
      alive = false
    }
  }, [code])

  useEffect(() => {
    if (knock === null || status !== 'waiting') return
    const timer = window.setInterval(() => {
      void guest_knock_poll(knock.id, knock.secret).then((res) => {
        if (!res.ok || res.data.state === 'denied') return set_status('denied')
        if (res.data.state === 'admitted' && res.data.board_url) {
          window.sessionStorage.setItem('tldraw-sync.guest-mode', '1')
          window.location.replace(res.data.board_url)
        }
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [knock, status])

  return { info, missing, status, set_knock, set_status }
}

export function GuestKnockPage({ code }: { code: string }) {
  const { info, missing, status, set_knock, set_status } = use_knock_state(code)

  const knock = async (name: string) => {
    const out = await guest_knock_send(code, name)
    if (!out.ok) return out.error
    set_knock({ id: out.data.id, secret: out.data.secret })
    set_status('waiting')
    return null
  }

  if (missing) {
    return (
      <Door title="This invite has run out" lead="A code works once, for ten minutes.">
        <p className="mp-door__note">Ask whoever invited you for a new code.</p>
      </Door>
    )
  }

  if (info === null) return <Door title="Finding the board" lead="" />

  const owner = info.owner_name
  return (
    <Door title={info.board_name} lead={`${owner} invites you to`} owner={owner}>
      {status === 'idle' && <KnockForm owner={owner} knock={knock} />}
      {status === 'waiting' && (
        <p className="mp-door__wait" role="status">
          Knocking. {owner} lets you in
          <span className="mp-door__dots" aria-hidden="true" />
        </p>
      )}
      {status === 'denied' && (
        <p className="mp-door__note" role="status">
          {owner} didn’t let you in this time.
        </p>
      )}
    </Door>
  )
}

// The door's one question: the guest's name, kept on their phone for next time, and the knock.
// knock answers what went wrong, or null.
function KnockForm(props: { owner: string; knock: (name: string) => Promise<string | null> }) {
  const [name, set_name] = useState(() => window.localStorage.getItem(guest_name_key) ?? '')
  const [error, set_error] = useState<string | null>(null)

  const submit = async () => {
    const clean = name.trim()
    if (!clean) return set_error('Your name first, so they know who knocks.')
    set_error(null)
    window.localStorage.setItem(guest_name_key, clean)
    set_error(await props.knock(clean))
  }

  return (
    <>
      <form
        className="mp-door__ask"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <label className="mp-door__label" htmlFor="mp-door-name">
          Your name
        </label>
        <span className="mp-door__line">
          <input
            id="mp-door-name"
            className="mp-door__name"
            value={name}
            maxLength={person_name_length_max}
            autoComplete="given-name"
            onChange={(event) => set_name(event.target.value)}
          />
          <Button kind="action" type="submit">
            Ask to join {icon_go}
          </Button>
        </span>
      </form>
      {error && <p className="mp-error">{error}</p>}
      <p className="mp-door__note">{props.owner} lets you in. You’ll draw on this board only.</p>
    </>
  )
}

export function GuestEndedPage() {
  return (
    <Door title="The room has closed" lead="Thanks for drawing">
      <p className="mp-door__note">Whoever invited you ended the room, or your pass ran out.</p>
    </Door>
  )
}

// The door: the brand at the top, the board's name in the middle, and the cast about it, each
// one answering a tap in its own voice.
type DoorProps = { title: string; lead: string; owner?: string; children?: ReactNode }

function Door({ title, lead, owner, children }: DoorProps) {
  return (
    <main className="mp-door">
      <p className="mp-door__brand">
        <BrandMark />
        tldraw-sync
      </p>
      <div className="mp-door__middle">
        <div className="mp-door__perch">
          <Cast who="bird" className="mp-door__bird" />
          <svg className="mp-door__branch" viewBox="0 0 160 12" aria-hidden="true">
            <path d="M3 7 C40 3, 90 10, 157 5" />
          </svg>
        </div>
        {lead && (
          <p className="mp-door__lead">
            {owner && <PersonDisc name={owner} owner />}
            {lead}
          </p>
        )}
        <h1 className="mp-door__title">{title}</h1>
        {children}
      </div>
      <Cast who="plant" className="mp-door__plant" />
      <Cast who="friends" className="mp-door__friends" />
    </main>
  )
}

// The mark's speech bubble and the wave written in it.
const mark_bubble = [
  'M62 40 C100 37 140 37 164 40 C178 42 184 52 184 66 C186 90 186 110 184 124 C183 138',
  '176 146 162 147 C134 150 110 150 94 150 C82 164 68 176 52 184 C60 170 62 158 60 146',
  'C46 142 40 132 40 120 C38 100 38 80 40 62 C41 48 50 41 62 40 Z',
].join(' ')
const mark_wave = [
  'M66 126 L67.3 123.7 L68.5 121.8 L69.8 120.5 L71 120 L72.3 120.5 L73.5 121.8 L74.8',
  '123.7 L76 126 L77.3 128.3 L78.5 130.2 L79.8 131.5 L81 132 L82.3 131.5 L83.5 130.2',
  'L84.8 128.3 L86 126 L87.3 123.7 L88.5 121.8 L89.8 120.5 L91 120 L92.3 120.5 L93.5',
  '121.8 L94.8 123.7 L96 126',
].join(' ')

// The app's mark, as the landing page shows it (site/media/logo.svg).
function BrandMark() {
  return (
    <svg className="mp-door__mark" viewBox="0 0 220 220" aria-hidden="true">
      <rect width="220" height="220" rx="50" fill="#2F5D46" />
      <path d={mark_bubble} fill="#FFFEFB" />
      <path
        d={mark_wave}
        fill="none"
        stroke="#2F5D46"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M112 106C96 80 126 52 160 56C166 82 138 110 112 106Z" fill="#2F5D46" />
      <path d="M153 63L114 104" stroke="#FFFEFB" strokeWidth="4" strokeLinecap="round" />
      <path d="M112 106L96 124" stroke="#2F5D46" strokeWidth="7" strokeLinecap="round" />
    </svg>
  )
}

type GuestBoardProps = {
  guest: { readonly id: string; readonly board: string; readonly name: string }
  board_name: string
  owner_name: string
}

export function GuestBoardPage({ guest, board_name, owner_name }: GuestBoardProps) {
  const board = use_board_store('draw', guest.board)
  const mp = use_board_multiplayer(guest.board, true)
  const [editor, set_editor] = useState<Editor | null>(null)
  const visibility = useMemo(() => () => 'inherit' as const, [])
  const [chat_open, chat_open_set] = useState(true)
  const unread = use_unread(mp.state.messages, guest.id, chat_open)

  if (mp.state.revoked) return <GuestEndedPage />

  if (board.status === 'loading') return <Notice text="Opening the shared board" />
  if (board.status === 'error') return <Notice text="Could not connect to the shared board." />

  const guest_shape_ids = () =>
    editor
      ? editor
          .getCurrentPageShapes()
          .filter((s) => shape_guest_stamp(s)?.id === guest.id)
          .slice(-16)
          .map((s) => s.id)
      : []

  // The app's own frame, as an owner's board stands in it, so the chat's drawer and its edge
  // work as they do there; a guest has no list of boards beside it.
  return (
    <div className="shell">
      <main className="board board--draw mp-guest" data-chat={chat_open} data-guest-id={guest.id}>
        <Surface
          store={board.store}
          initial_tool="draw"
          onMount={(ed) => {
            guest_pen(ed, guest)
            set_editor(ed)
          }}
          visibility={visibility}
          tools={pencil_tools}
        >
          {editor && <ToolStrip />}
        </Surface>
        <div className="mp-guest-bar">
          <PersonDisc name={guest.name} />
          <span className="mp-guest-bar__board">{board_name}</span>
          <span className="mp-guest-bar__badge">Guest</span>
        </div>
        <div className="corner">
          <ChatButton
            open={chat_open}
            unread={chat_open ? 0 : unread}
            present={null}
            onToggle={() => chat_open_set(!chat_open)}
          />
        </div>
        <ChatDrawer role="draw" open={chat_open} onClose={() => chat_open_set(false)}>
          <GuestChat
            guest_id={guest.id}
            owner_name={owner_name}
            messages={mp.state.messages}
            drafts={mp.state.drafts}
            onPost={mp.post_people}
            onDraft={(text) => mp.submit_draft(text, guest_shape_ids(), null)}
            onCancel={(id) => void mp.cancel_draft(id)}
          />
        </ChatDrawer>
      </main>
    </div>
  )
}

// What others said since the guest last had the chat open.
function use_unread(messages: readonly PeopleMessage[], guest_id: string, open: boolean) {
  const heard = messages.filter((message) => message.author_id !== guest_id).length
  const [seen, seen_set] = useState(0)
  useEffect(() => {
    if (open) seen_set(heard)
  }, [open, heard])
  return Math.max(0, heard - seen)
}

// A guest's pen: small, blue on the grid, and every shape it draws carries the guest's name.
function guest_pen(editor: Editor, guest: { readonly id: string; readonly name: string }) {
  editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
  editor.updateInstanceState({ isGridMode: true })
  editor.setStyleForNextShapes(DefaultSizeStyle, 's')
  editor.setStyleForNextShapes(DefaultColorStyle, 'blue')
  editor.getInitialMetaForShape = () => ({ guest: { id: guest.id, name: guest.name } })
}

type ChatProps = {
  guest_id: string
  owner_name: string
  messages: readonly PeopleMessage[]
  drafts: readonly GuestDraftView[]
  onPost: (text: string) => Promise<string | null>
  onDraft: (text: string) => Promise<string | null>
  onCancel: (id: string) => void
}

const ask_receipt: Record<GuestDraftView['state'], (owner: string) => string> = {
  pending: (owner) => `Waiting for ${owner}`,
  accepted: () => 'Sent on',
  dismissed: () => 'Not sent',
}

// The guest's chat in time order: what people said, and the guest's own asks with what became
// of each.
function guest_lines(props: ChatProps): PeopleLine[] {
  const { owner_name, messages, drafts } = props
  const said: PeopleLine[] = messages.map((message) => ({
    key: message.id,
    mine: message.author_kind === 'guest' && message.author_id === props.guest_id,
    name: message.author_name,
    guest: message.author_kind === 'guest',
    text: message.text,
    at_ms: message.created_at_ms,
  }))
  const asked: PeopleLine[] = drafts.map((draft) => ({
    key: draft.id,
    mine: true,
    name: draft.guest_name,
    guest: true,
    text: draft.text,
    at_ms: draft.created_at_ms,
    label: 'For an agent',
    receipt: ask_receipt[draft.state](owner_name),
    undo:
      draft.state === 'pending'
        ? { word: 'Take back', run: () => props.onCancel(draft.id) }
        : undefined,
  }))
  return [...said, ...asked].sort((a, b) => a.at_ms - b.at_ms)
}

// The guest's chat: the people's chat, with their asks of an agent among their own words.
// The well writes to people; "Ask an agent" turns it to an ask, which goes to the owner first.
function GuestChat(props: ChatProps) {
  const { owner_name } = props
  const [asking, asking_set] = useState(false)
  const lines = guest_lines(props)
  const send = async (text: string) => {
    const refused = await (asking ? props.onDraft(text) : props.onPost(text))

    if (refused === null) asking_set(false)

    return refused
  }
  return (
    <div className="chat">
      <header className="chat__head">
        <div className="chat__head-row">
          <span className="chat__agent mp-people-chip">People</span>
        </div>
      </header>
      <div className="chat__scroll">
        <PeopleThread
          lines={lines}
          rules={`${owner_name}’s shapes are locked. Earlier chat stays hidden.`}
        />
      </div>
      <PeopleComposer
        key={asking ? 'ask' : 'say'}
        hint={asking ? 'Ask an agent' : `Message ${owner_name}`}
        label={asking ? 'Ask an agent' : 'Message to people'}
        send={send}
        under={
          asking ? (
            <>
              <span>Your scribbles go with it. {owner_name} reads it first.</span>
              <Button kind="quiet" onClick={() => asking_set(false)}>
                Back
              </Button>
            </>
          ) : (
            <>
              <span className="mp-under__said">
                {icon_unseen}
                Agents don’t see this
              </span>
              <Button kind="action" onClick={() => asking_set(true)}>
                Ask an agent
              </Button>
            </>
          )
        }
      />
    </div>
  )
}

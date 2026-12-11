// Guest-side screens: 1-field Knock-to-Join screen and the stripped Guest Board view (distinct
// guest badge + slate color + locked owner shapes + people chat + Draft & Approve submission).

import { useEffect, useMemo, useState } from 'react'
import { DefaultColorStyle, DefaultSizeStyle, type Editor } from 'tldraw'
import { shape_guest_stamp, type GuestDraftView, type PeopleMessage } from '../shared/multiplayer'
import { use_board_store } from './board_store'
import { Button } from './button'
import {
  guest_knock_poll,
  guest_knock_send,
  invite_info_fetch,
  use_board_multiplayer,
} from './multiplayer_data'
import { Notice } from './notice'
import { Surface } from './surface'
import { pencil_tools } from './pencil_selection'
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
  const [name, set_name] = useState(() => window.localStorage.getItem(guest_name_key) ?? '')
  const [error, set_error] = useState<string | null>(null)

  const submit = async () => {
    const clean = name.trim()
    if (!clean) return set_error('Enter your name to knock.')
    set_error(null)
    window.localStorage.setItem(guest_name_key, clean)
    const out = await guest_knock_send(code, clean)
    if (!out.ok) return set_error(out.error)
    set_knock({ id: out.data.id, secret: out.data.secret })
    set_status('waiting')
  }

  if (missing) {
    return (
      <GuestCard
        title="Invite expired"
        subtitle="That 1-time invite code was used or ran out. Ask the host for a fresh code."
      />
    )
  }

  const sub = info
    ? `Hosted by ${info.owner_name} · this board only · drafts wait for their accept`
    : 'Checking invite…'
  return (
    <GuestCard title={info ? `Join ${info.board_name}` : 'Joining board'} subtitle={sub}>
      {status === 'waiting' && (
        <p className="mp-draft__text">Waiting for {info?.owner_name ?? 'the host'} to admit you…</p>
      )}
      {status === 'denied' && <p className="mp-error">Your request to join was not admitted.</p>}
      {status === 'idle' && info && (
        <>
          <input
            className="mp-input"
            value={name}
            maxLength={24}
            placeholder="Your name"
            aria-label="Your name"
            onChange={(e) => set_name(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
          />
          {error && <p className="mp-error">{error}</p>}
          <div className="sheet-foot">
            <span />
            <Button kind="main" onClick={() => void submit()}>
              Ask to join
            </Button>
          </div>
        </>
      )}
    </GuestCard>
  )
}

export function GuestEndedPage() {
  return (
    <GuestCard
      title="Session ended"
      subtitle="The host closed this guest room, or your guest pass expired."
    />
  )
}

function GuestCard({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle: string
  children?: import('react').ReactNode
}) {
  return (
    <main className="mp-knock-page">
      <div className="mp-knock-panel">
        <h1 className="mp-knock-panel__title">{title}</h1>
        <p className="mp-sheet__sub">{subtitle}</p>
        {children}
      </div>
    </main>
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

  if (mp.state.revoked) {
    return (
      <GuestCard
        title="Session ended"
        subtitle={`${owner_name} closed this guest room, or your guest pass expired.`}
      />
    )
  }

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

  return (
    <main className="mp-guest-shell" data-guest-id={guest.id}>
      <div className="mp-guest-canvas">
        <div className="mp-guest-bar">
          <span className="mp-disc" aria-hidden="true">
            {guest.name.slice(0, 1)}
          </span>
          <span className="mp-guest-bar__board">{board_name}</span>
          <span className="mp-guest-bar__badge">Guest · {guest.name}</span>
        </div>
        <Surface
          store={board.store}
          initial_tool="draw"
          onMount={(ed) => {
            ed.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
            ed.updateInstanceState({ isGridMode: true })
            ed.setStyleForNextShapes(DefaultSizeStyle, 's')
            ed.setStyleForNextShapes(DefaultColorStyle, 'blue')
            ed.getInitialMetaForShape = () => ({ guest: { id: guest.id, name: guest.name } })
            set_editor(ed)
          }}
          visibility={visibility}
          tools={pencil_tools}
        />
      </div>
      <GuestDrawer
        owner_name={owner_name}
        messages={mp.state.messages}
        drafts={mp.state.drafts}
        onPost={mp.post_people}
        onDraft={(text) => mp.submit_draft(text, guest_shape_ids(), null)}
        onCancel={(id) => void mp.cancel_draft(id)}
      />
    </main>
  )
}

function GuestDrawer({
  owner_name,
  messages,
  drafts,
  onPost,
  onDraft,
  onCancel,
}: {
  owner_name: string
  messages: readonly PeopleMessage[]
  drafts: readonly GuestDraftView[]
  onPost: (text: string) => Promise<string | null>
  onDraft: (text: string) => Promise<string | null>
  onCancel: (id: string) => void
}) {
  const [tab, set_tab] = useState<'chat' | 'draft'>('chat')
  const [input, set_input] = useState('')
  const [err, set_err] = useState<string | null>(null)

  const send = async () => {
    const clean = input.trim()
    if (!clean) return
    const problem = await (tab === 'chat' ? onPost(clean) : onDraft(clean))
    if (problem) return set_err(problem)
    set_input('')
    set_err(null)
  }

  const hint = tab === 'draft' ? 'Attaches your scribbles' : 'Agents do not see this'
  const holder =
    tab === 'chat' ? `Message ${owner_name}…` : 'Describe your scribbles for the agent…'
  return (
    <aside className="mp-guest-drawer" aria-label="Guest chat">
      <div className="mp-guest-drawer__head">
        <div className="mp-guest-tabs">
          <Button kind={tab === 'chat' ? 'main' : 'quiet'} onClick={() => set_tab('chat')}>
            People chat
          </Button>
          <Button kind={tab === 'draft' ? 'main' : 'quiet'} onClick={() => set_tab('draft')}>
            Draft for agent
          </Button>
        </div>
      </div>
      <GuestFeed
        tab={tab}
        owner_name={owner_name}
        messages={messages}
        drafts={drafts}
        onCancel={onCancel}
      />
      <div className="mp-guest-foot">
        <input
          className="mp-input"
          value={input}
          placeholder={holder}
          aria-label={tab === 'chat' ? 'Message host' : 'Draft prompt for agent'}
          onChange={(e) => set_input(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void send()}
        />
        {err && <p className="mp-error">{err}</p>}
        <div className="sheet-foot">
          <span className="mp-knock-hint">{hint}</span>
          <Button kind="main" onClick={() => void send()}>
            {tab === 'chat' ? 'Send' : 'Send draft'}
          </Button>
        </div>
      </div>
    </aside>
  )
}

function GuestFeed({
  tab,
  owner_name,
  messages,
  drafts,
  onCancel,
}: {
  tab: 'chat' | 'draft'
  owner_name: string
  messages: readonly PeopleMessage[]
  drafts: readonly GuestDraftView[]
  onCancel: (id: string) => void
}) {
  return (
    <div className="mp-guest-feed">
      <p className="mp-knock-hint">
        Owner shapes are locked · earlier chat hidden · drafts wait for {owner_name}
      </p>
      {tab === 'chat' &&
        messages.map((msg) => (
          <div key={msg.id} className="mp-people-msg">
            <span className="mp-people-msg__who" data-kind={msg.author_kind}>
              {msg.author_name}
            </span>
            <p className="mp-draft__text">{msg.text}</p>
          </div>
        ))}
      {tab === 'draft' &&
        drafts.map((draft) => (
          <div key={draft.id} className="mp-draft">
            <div className="mp-draft__top">
              <span className="mp-draft__who">
                {draft.state === 'pending'
                  ? `Waiting for ${owner_name}`
                  : draft.state === 'accepted'
                    ? 'Accepted & sent'
                    : 'Dismissed'}
              </span>
              <span className="mp-draft__hash">#{draft.bundle_hash.slice(0, 4)}</span>
            </div>
            <p className="mp-draft__text">{draft.text}</p>
            {draft.state === 'pending' && (
              <Button kind="quiet" onClick={() => onCancel(draft.id)}>
                Withdraw
              </Button>
            )}
          </div>
        ))}
    </div>
  )
}

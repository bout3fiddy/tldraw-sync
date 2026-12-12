// What the owner sees of guests. The invite: its code to scan or type, how long it works, who
// is at the door and who is in. Who is here, in a line under the chat's head. A guest's words
// for an agent, waiting in the agent's chat as the guest's own message, until the owner sends
// them on. The people's chat is a chat of the list (`people_chat.tsx`). The approved Paper
// design "Redesign, gently rounded (12 Dec)".

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  invite_ttl_ms,
  type GuestDraftView,
  type GuestListed,
  type KnockListed,
  type PeopleMessage,
} from '../shared/multiplayer'
import { assert } from '../shared/assert'
import { Button } from './button'
import type { PeopleRoom } from './chat_rooms'
import type { InviteInfo } from './multiplayer_data'
import { PeopleComposer, PeopleThread, names_said, type PeopleLine } from './people_chat'
import { QrCode, qr_modules } from './qr_code'
import { icon_lock } from './icons'
import './multiplayer.css'

type InviteSheetProps = {
  board_title: string
  invite: InviteInfo | null
  knocks: readonly KnockListed[]
  guests: readonly GuestListed[]
  error: string | null
  onCreate: () => void
  onAdmit: (knock_id: string) => void
  onDeny: (knock_id: string) => void
  onKick: (guest_id: string) => void
  onEndRoom: () => void
  onClose: () => void
}

// The invite: the code on its own side, to scan or type; the people on the other. On a phone
// the two stand one above the other, in a sheet from the foot of the screen.
export function InviteSheet(props: InviteSheetProps) {
  const { board_title, invite, knocks, guests, error, onClose } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const minted = useRef(false)
  const title_id = useId()

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useEffect(() => {
    if (invite !== null || minted.current) return

    minted.current = true
    props.onCreate()
  }, [invite, props.onCreate])

  return (
    <dialog
      ref={dialog}
      className="rail__confirm mp-invite"
      aria-labelledby={title_id}
      onCancel={onClose}
      onClick={(event) => event.target === dialog.current && onClose()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="mp-invite__head">
        <p className="mp-label">Invite a guest</p>
        <h3 id={title_id} className="mp-invite__title">
          {board_title}
        </h3>
        <p className="mp-invite__sub">
          They see this board and nothing else. Your agents only hear them when you say yes.
        </p>
      </div>
      <div className="mp-invite__code">
        {invite ? (
          <InviteCode invite={invite} onCreate={props.onCreate} />
        ) : (
          <p className="mp-quiet">Making a code</p>
        )}
      </div>
      <div className="mp-invite__people">
        <AtTheDoor
          knocks={knocks}
          empty={guests.length === 0}
          onAdmit={props.onAdmit}
          onDeny={props.onDeny}
        />
        <InTheRoom guests={guests} onKick={props.onKick} />
        {error && <p className="mp-error">{error}</p>}
        <div className="sheet-foot">
          {guests.length > 0 ? (
            <Button kind="danger" onClick={props.onEndRoom}>
              End the room
            </Button>
          ) : (
            <span />
          )}
          <Button kind="main" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </dialog>
  )
}

// The code, crisp, inside green crop marks on white; under it the same code as words, how long
// it works, and what can be done with it.
function InviteCode({ invite, onCreate }: { invite: InviteInfo; onCreate: () => void }) {
  const [copied, copied_set] = useState(false)
  const modules = useMemo(() => qr_modules(invite.url), [invite.url])
  const copy = () => {
    void navigator.clipboard?.writeText(invite.url).then(() => {
      copied_set(true)
      window.setTimeout(() => copied_set(false), 1800)
    })
  }
  return (
    <div className="mp-code" data-invite-url={invite.url}>
      <div className="mp-code__frame">
        <span className="mp-code__crop" data-at="top-left" aria-hidden="true" />
        <span className="mp-code__crop" data-at="top-right" aria-hidden="true" />
        <span className="mp-code__crop" data-at="bottom-left" aria-hidden="true" />
        <span className="mp-code__crop" data-at="bottom-right" aria-hidden="true" />
        <QrCode modules={modules} look="crisp" title="Guest invite QR code" />
      </div>
      <p className="mp-code__or">Scan with a phone’s camera, or send the link</p>
      <TimeLeft expires_ms={invite.expires_ms} />
      <div className="mp-code__do">
        <Button kind="action" onClick={copy}>
          {copied ? 'Copied' : 'Copy link'}
        </Button>
        <Button kind="quiet" onClick={onCreate}>
          New code
        </Button>
      </div>
    </div>
  )
}

// How long the code still works, as a thin bar that empties and the minutes left.
function TimeLeft({ expires_ms }: { expires_ms: number }) {
  const [now_ms, now_set] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => now_set(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const left_ms = Math.max(0, expires_ms - now_ms)
  const share = Math.min(1, left_ms / invite_ttl_ms)
  const seconds = Math.ceil(left_ms / 1000)
  const left = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} left`
  assert(share >= 0 && share <= 1, 'the bar is a share of the code’s life')
  return (
    <div className="mp-time">
      <span className="mp-time__bar" aria-hidden="true">
        <span style={{ width: `${share * 100}%` }} />
      </span>
      <span className="mp-time__words">
        <span>Works once</span>
        <span>{left_ms === 0 ? 'Ran out' : left}</span>
      </span>
    </div>
  )
}

type DoorProps = {
  knocks: readonly KnockListed[]
  empty: boolean
  onAdmit: (id: string) => void
  onDeny: (id: string) => void
}

function AtTheDoor({ knocks, empty, onAdmit, onDeny }: DoorProps) {
  if (knocks.length === 0 && !empty) return null

  return (
    <section className="mp-part" aria-label="At the door">
      <p className="mp-label">At the door</p>
      {knocks.length === 0 && (
        <p className="mp-quiet">Nobody yet. Let them scan, or send the link.</p>
      )}
      {knocks.map((knock) => (
        <div key={knock.id} className="mp-person">
          <PersonDisc name={knock.name} />
          <span className="mp-person__what">
            <span className="mp-person__name">{knock.name}</span>
            <span className="mp-person__line">Wants to draw with you</span>
          </span>
          <Button kind="quiet" onClick={() => onDeny(knock.id)}>
            Deny
          </Button>
          <Button kind="firm" aria-label={`Let ${knock.name} in`} onClick={() => onAdmit(knock.id)}>
            Let in
          </Button>
        </div>
      ))}
    </section>
  )
}

const since_format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

function InTheRoom({
  guests,
  onKick,
}: {
  guests: readonly GuestListed[]
  onKick: (id: string) => void
}) {
  if (guests.length === 0) return null

  return (
    <section className="mp-part" aria-label="In the room">
      <p className="mp-label">In the room</p>
      {guests.map((guest) => (
        <div key={guest.id} className="mp-person">
          <PersonDisc name={guest.name} />
          <span className="mp-person__what">
            <span className="mp-person__name">{guest.name}</span>
            <span className="mp-person__line">
              Guest since {since_format.format(guest.admitted_ms)}
            </span>
          </span>
          <Button
            kind="danger"
            aria-label={`Remove ${guest.name}`}
            onClick={() => onKick(guest.id)}
          >
            Remove
          </Button>
        </div>
      ))}
    </section>
  )
}

// A person's initial in a disc: a guest's in slate, the owner's in moss, as their words are.
export function PersonDisc({ name, owner = false }: { name: string; owner?: boolean }) {
  return (
    <span className="mp-disc" data-owner={owner} aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

type LineProps = {
  guests: readonly GuestListed[]
  knocks: readonly KnockListed[]
  onManage: () => void
  onAdmit: (id: string) => void
}

// Who is here, under the chat's head in every chat: a knock first, since it waits.
export function GuestsLine({ guests, knocks, onManage, onAdmit }: LineProps) {
  const knock = knocks[0]

  if (knock === undefined && guests.length === 0) return null

  const names = guests.map((guest) => guest.name)
  return (
    <div className="mp-line" role="status">
      <span className="mp-line__discs" aria-hidden="true">
        {(knock ? [knock.name] : names.slice(0, 3)).map((name) => (
          <PersonDisc key={name} name={name} />
        ))}
      </span>
      <span className="mp-line__words">
        {knock
          ? `${knock.name} is at the door`
          : `${names_said(names)} ${names.length === 1 ? 'is' : 'are'} here`}
      </span>
      {knock && (
        <Button kind="action" aria-label={`Let ${knock.name} in`} onClick={() => onAdmit(knock.id)}>
          Let in
        </Button>
      )}
      <Button kind="quiet" onClick={onManage}>
        Manage
      </Button>
    </div>
  )
}

type Decide = (
  draft_id: string,
  bundle_hash: string,
  action: 'accept' | 'dismiss',
  edited?: string,
) => Promise<string | null>

// A guest's words for an agent, waiting in the agent's chat as the guest's message: frozen as
// they sent them, seen by no agent until the owner sends them on.
export function GuestAsks(props: {
  drafts: readonly GuestDraftView[]
  agents: readonly string[]
  onDecide: Decide
}) {
  const pending = props.drafts.filter((draft) => draft.state === 'pending')

  if (pending.length === 0) return null

  return (
    <ol className="chat__lane mp-asks" aria-label="Guests asking agents">
      {pending.map((draft) => (
        <GuestAsk key={draft.id} draft={draft} agents={props.agents} onDecide={props.onDecide} />
      ))}
    </ol>
  )
}

function GuestAsk({
  draft,
  agents,
  onDecide,
}: {
  draft: GuestDraftView
  agents: readonly string[]
  onDecide: Decide
}) {
  const [editing, editing_set] = useState(false)
  const [text, text_set] = useState(draft.text)
  const [busy, busy_set] = useState(false)
  const [refusal, refusal_set] = useState<string | null>(null)
  const agent = draft.agent ?? (agents.length === 1 ? agents[0]! : null)
  const run = async (action: 'accept' | 'dismiss') => {
    busy_set(true)
    refusal_set(null)
    const edited =
      action === 'accept' && editing && text.trim() !== draft.text ? text.trim() : undefined
    const refused = await onDecide(draft.id, draft.bundle_hash, action, edited)
    busy_set(false)
    refusal_set(refused)
  }
  const scribbles = draft.shape_count === 1 ? '1 scribble' : `${draft.shape_count} scribbles`
  return (
    <li className="mp-said mp-ask" data-guest="true">
      <span className="mp-ask__who">
        <PersonDisc name={draft.guest_name} />
        <strong>{draft.guest_name}</strong> wants to ask {agent ?? 'an agent'}
      </span>
      <div className="mp-said__slip">
        {editing ? (
          <textarea
            className="mp-ask__edit"
            value={text}
            aria-label={`Words for ${agent ?? 'the agent'}`}
            onChange={(event) => text_set(event.target.value)}
          />
        ) : (
          <p className="chat__words">{draft.text}</p>
        )}
        {draft.shape_count > 0 && (
          <p className="mp-ask__shapes">
            {scribbles} go with it
            {draft.extracted_texts.length > 0 && (
              <>, reading “{draft.extracted_texts.join('”, “')}”</>
            )}
          </p>
        )}
      </div>
      <p className="mp-ask__note">
        {icon_lock}
        Frozen as {draft.guest_name} sent it.{' '}
        {agent ? `${agent} sees it only if you send it.` : 'No agent sees it unless you send it.'}
      </p>
      {refusal && <p className="mp-error">{refusal}</p>}
      <div className="mp-ask__do">
        <Button kind="firm" disabled={busy} onClick={() => void run('accept')}>
          {agent ? `Send to ${agent}` : 'Send on'}
        </Button>
        <Button kind="action" disabled={busy} onClick={() => editing_set((was) => !was)}>
          {editing ? 'Keep as sent' : 'Edit'}
        </Button>
        <Button kind="quiet" disabled={busy} onClick={() => void run('dismiss')}>
          Dismiss
        </Button>
      </div>
    </li>
  )
}

type RoomProps = {
  messages: readonly PeopleMessage[]
  guests: readonly GuestListed[]
  knocks: readonly KnockListed[]
  open: boolean
  choose: (open: boolean) => void
  seen: number
  onManage: () => void
  onAdmit: (id: string) => void
  onPost: (text: string) => Promise<string | null>
}

// The owner's people's chat, for the list of chats: there once a guest has knocked, come in or
// said something, and not before.
export function people_room(props: RoomProps): PeopleRoom | undefined {
  const { messages, guests, knocks } = props

  if (messages.length === 0 && guests.length === 0 && knocks.length === 0) return undefined

  const names = guests.map((guest) => guest.name)
  const last = messages.at(-1)
  const heard = messages.filter((message) => message.author_kind === 'guest').length
  const lines: PeopleLine[] = messages.map((message) => ({
    key: message.id,
    mine: message.author_kind === 'owner',
    name: message.author_name,
    guest: message.author_kind === 'guest',
    text: message.text,
    at_ms: message.created_at_ms,
  }))
  return {
    open: props.open,
    choose: props.choose,
    names: names.length > 0 ? names_said(names) : 'People',
    last: last ? `${last.author_name}: ${last.text}` : null,
    at_ms: last?.created_at_ms ?? null,
    unread: props.open ? 0 : Math.max(0, heard - props.seen),
    line: (
      <GuestsLine
        guests={guests}
        knocks={knocks}
        onManage={props.onManage}
        onAdmit={props.onAdmit}
      />
    ),
    thread: (
      <PeopleThread lines={lines} rules="Only people read this chat. Your agents never hear it." />
    ),
    foot: (
      <PeopleComposer
        hint={names.length > 0 ? `Message ${names_said(names)}` : 'Message your guests'}
        label="Message to people"
        send={props.onPost}
      />
    ),
  }
}

// While the chat is put away, who is at the door or here, in one stone at the top of the board
// that opens the invite.
export function GuestsStone(props: {
  guests: readonly GuestListed[]
  knocks: readonly KnockListed[]
  onOpen: () => void
}) {
  const knock = props.knocks[0]
  const names = props.guests.map((guest) => guest.name)
  if (!knock && names.length === 0) return null

  const label = knock
    ? `${knock.name} is knocking`
    : `${names_said(names)} ${names.length === 1 ? 'is' : 'are'} here`
  return (
    <div className="mp-pill" data-knock={knock !== undefined}>
      <Button kind="action" aria-label={label} onClick={props.onOpen}>
        <PersonDisc name={knock?.name ?? names[0]!} />
        <span className="mp-pill__words">{label}</span>
      </Button>
    </div>
  )
}

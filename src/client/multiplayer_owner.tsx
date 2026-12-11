// Owner-side multiplayer UI: Invite & Knock-to-Admit bottom sheet, quiet guest presence pill,
// and inline Draft & Approve review block inside chat (word-only actions, zero boxy cards).

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import qrcode from 'qrcode-generator'
import type { GuestDraftView, GuestListed, KnockListed, PeopleMessage } from '../shared/multiplayer'
import { Button } from './button'
import type { InviteInfo } from './multiplayer_data'
import './multiplayer.css'

type InviteSheetProps = {
  board_title: string
  invite: InviteInfo | null
  knocks: readonly KnockListed[]
  guests: readonly GuestListed[]
  guest_shapes_count: number
  error: string | null
  onCreate: () => void
  onAdmit: (knock_id: string) => void
  onDeny: (knock_id: string) => void
  onKick: (guest_id: string) => void
  onEndRoom: () => void
  onClose: () => void
}

export function InviteSheet(props: InviteSheetProps) {
  const { board_title, invite, knocks, guests, guest_shapes_count, error, onClose } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const minted = useRef(false)
  const title_id = useId()

  useEffect(() => {
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [])

  useEffect(() => {
    if (invite === null && !minted.current) {
      minted.current = true
      props.onCreate()
    }
  }, [invite, props.onCreate])

  return (
    <dialog
      ref={dialog}
      className="rail__confirm"
      aria-labelledby={title_id}
      onCancel={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="board-packs__sheet">
        <div className="mp-sheet__head">
          <h3 id={title_id} className="mp-sheet__title">
            Invite to {board_title}
          </h3>
          <p className="mp-sheet__sub">
            This board only · prior chat stays hidden · drafts wait for your accept
          </p>
        </div>
        {invite && <InviteQrRow invite={invite} onCreate={props.onCreate} />}
        <InviteKnocks knocks={knocks} onAdmit={props.onAdmit} onDeny={props.onDeny} />
        <InviteGuests
          guests={guests}
          guest_shapes_count={guest_shapes_count}
          onKick={props.onKick}
        />
        {error && <p className="mp-error">{error}</p>}
        <div className="sheet-foot">
          {guests.length > 0 ? (
            <Button kind="danger" onClick={props.onEndRoom}>
              End room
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

function InviteQrRow({ invite, onCreate }: { invite: InviteInfo; onCreate: () => void }) {
  const [copied, set_copied] = useState(false)
  const copy_link = () => {
    void navigator.clipboard?.writeText(invite.url).then(() => {
      set_copied(true)
      window.setTimeout(() => set_copied(false), 1800)
    })
  }
  return (
    <div className="mp-qr-row" data-invite-url={invite.url}>
      <QrGraphic url={invite.url} />
      <div className="mp-qr-meta">
        <span className="mp-knock-name">1-time code</span>
        <span className="mp-knock-hint">Expires in 10 min · direct P2P shows your home IP</span>
        <div className="mp-qr-actions">
          <Button kind="action" onClick={copy_link}>
            {copied ? 'Copied' : 'Copy link'}
          </Button>
          <Button kind="quiet" onClick={onCreate}>
            New code
          </Button>
        </div>
      </div>
    </div>
  )
}

function InviteKnocks({
  knocks,
  onAdmit,
  onDeny,
}: {
  knocks: readonly KnockListed[]
  onAdmit: (id: string) => void
  onDeny: (id: string) => void
}) {
  if (knocks.length === 0) return null
  return (
    <>
      <hr className="mp-rule" />
      <p className="mp-section-label">Knocking now</p>
      {knocks.map((knock) => (
        <div key={knock.id} className="mp-knock-row">
          <div className="mp-knock-who">
            <span className="mp-disc" aria-hidden="true">
              {knock.name.slice(0, 1)}
            </span>
            <div className="mp-knock-copy">
              <span className="mp-knock-name">{knock.name} wants to join</span>
              <span className="mp-knock-hint">Draw, people chat and frozen drafts only</span>
            </div>
          </div>
          <div className="mp-actions">
            <Button kind="quiet" onClick={() => onDeny(knock.id)}>
              Deny
            </Button>
            <Button kind="main" onClick={() => onAdmit(knock.id)}>
              Admit {knock.name}
            </Button>
          </div>
        </div>
      ))}
    </>
  )
}

function InviteGuests({
  guests,
  guest_shapes_count,
  onKick,
}: {
  guests: readonly GuestListed[]
  guest_shapes_count: number
  onKick: (id: string) => void
}) {
  if (guests.length === 0) return null
  return (
    <>
      <hr className="mp-rule" />
      <p className="mp-section-label">In this room</p>
      {guests.map((guest) => (
        <div key={guest.id} className="mp-actions">
          <div className="mp-knock-who">
            <span className="mp-disc" aria-hidden="true">
              {guest.name.slice(0, 1)}
            </span>
            <div className="mp-knock-copy">
              <span className="mp-knock-name">{guest.name}</span>
              <span className="mp-knock-hint">
                Guest · {guest_shapes_count} shapes hidden from agents
              </span>
            </div>
          </div>
          <Button kind="danger" onClick={() => onKick(guest.id)}>
            Kick
          </Button>
        </div>
      ))}
    </>
  )
}

function QrGraphic({ url }: { url: string }) {
  const cells = useMemo(() => {
    const qr = qrcode(0, 'L')
    qr.addData(url)
    qr.make()
    const n = qr.getModuleCount()
    const dark: [number, number][] = []
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) dark.push([c, r])
    }
    return { n, dark }
  }, [url])

  return (
    <div className="mp-qr-box" aria-label="Guest invite QR code">
      <svg width="124" height="124" viewBox={`0 0 ${cells.n} ${cells.n}`}>
        {cells.dark.map(([x, y]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="var(--ink)" />
        ))}
      </svg>
    </div>
  )
}

type DraftsProps = {
  drafts: readonly GuestDraftView[]
  messages: readonly PeopleMessage[]
  guests: readonly GuestListed[]
  knocks: readonly KnockListed[]
  onOpenInvite: () => void
  onDecide: (
    draft_id: string,
    bundle_hash: string,
    action: 'accept' | 'dismiss',
    edited?: string,
  ) => Promise<string | null>
  onPostPeople: (text: string) => Promise<string | null>
}

export function OwnerMultiplayerStrip(props: DraftsProps) {
  const pending = props.drafts.filter((d) => d.state === 'pending')
  const active = pending.length > 0 || props.guests.length > 0 || props.knocks.length > 0
  if (!active && props.messages.length === 0) return null

  return (
    <section className="mp-drafts" aria-label="Guest activity">
      {(props.guests.length > 0 || props.knocks.length > 0) && (
        <div className="mp-actions">
          <span className="mp-draft__who">
            {props.knocks.length > 0
              ? `${props.knocks[0]!.name} is knocking`
              : `${props.guests.map((g) => g.name).join(', ')} in room`}
          </span>
          <Button kind="action" onClick={props.onOpenInvite}>
            {props.knocks.length > 0 ? 'Review knock' : 'Manage'}
          </Button>
        </div>
      )}
      {pending.map((draft) => (
        <PendingDraftItem key={draft.id} draft={draft} onDecide={props.onDecide} />
      ))}
      <OwnerPeopleBlock
        messages={props.messages}
        has_guests={props.guests.length > 0}
        onPost={props.onPostPeople}
      />
    </section>
  )
}

function OwnerPeopleBlock({
  messages,
  has_guests,
  onPost,
}: {
  messages: readonly PeopleMessage[]
  has_guests: boolean
  onPost: (text: string) => Promise<string | null>
}) {
  const [reply, set_reply] = useState('')
  const [err, set_err] = useState<string | null>(null)
  if (messages.length === 0) return null

  const send = async () => {
    const trimmed = reply.trim()
    if (!trimmed) return
    const problem = await onPost(trimmed)
    if (problem) return set_err(problem)
    set_reply('')
    set_err(null)
  }

  return (
    <div className="mp-knock-row">
      <p className="mp-section-label">People chat</p>
      {messages.slice(-4).map((msg) => (
        <div key={msg.id} className="mp-people-msg">
          <span className="mp-people-msg__who" data-kind={msg.author_kind}>
            {msg.author_name}
          </span>
          <p className="mp-draft__text">{msg.text}</p>
        </div>
      ))}
      {has_guests && (
        <div className="mp-actions">
          <input
            className="mp-input"
            value={reply}
            placeholder="Reply to guest (agents do not see this)"
            onChange={(e) => set_reply(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void send()}
          />
          <Button kind="action" onClick={() => void send()}>
            Send
          </Button>
        </div>
      )}
      {err && <p className="mp-error">{err}</p>}
    </div>
  )
}

function PendingDraftItem(props: { draft: GuestDraftView; onDecide: DraftsProps['onDecide'] }) {
  const { draft, onDecide } = props
  const [editing, set_editing] = useState(false)
  const [text, set_text] = useState(draft.text)
  const [busy, set_busy] = useState(false)
  const [err, set_err] = useState<string | null>(null)

  const run = async (action: 'accept' | 'dismiss') => {
    set_busy(true)
    set_err(null)
    const edited = action === 'accept' && editing ? text : undefined
    const problem = await onDecide(draft.id, draft.bundle_hash, action, edited)
    set_busy(false)
    if (problem) set_err(problem)
  }

  const target = draft.agent ? `to ${draft.agent}` : 'to agent'
  return (
    <div className="mp-draft">
      <div className="mp-draft__top">
        <span className="mp-draft__who">
          <span className="mp-disc" aria-hidden="true">
            {draft.guest_name.slice(0, 1)}
          </span>
          {draft.guest_name} wants to send {target}
        </span>
        <span className="mp-draft__hash">#{draft.bundle_hash.slice(0, 4)}</span>
      </div>
      {editing ? (
        <textarea
          className="mp-draft__edit"
          value={text}
          aria-label="Edit guest prompt before sending"
          onChange={(e) => set_text(e.target.value)}
        />
      ) : (
        <p className="mp-draft__text">{draft.text}</p>
      )}
      {draft.shape_count > 0 && <DraftAttach draft={draft} />}
      {err && <p className="mp-error">{err}</p>}
      <div className="mp-actions">
        <div className="mp-actions__left">
          <Button kind="quiet" disabled={busy} onClick={() => void run('dismiss')}>
            Dismiss
          </Button>
          <Button kind="quiet" disabled={busy} onClick={() => set_editing((v) => !v)}>
            {editing ? 'Preview' : 'Edit'}
          </Button>
        </div>
        <Button kind="main" disabled={busy} onClick={() => void run('accept')}>
          Accept &amp; send
        </Button>
      </div>
    </div>
  )
}

function DraftAttach({ draft }: { draft: GuestDraftView }) {
  const words =
    draft.extracted_texts.length > 0
      ? draft.extracted_texts.join(' · ')
      : 'No text inside attached strokes'
  return (
    <div className="mp-draft__attach">
      <span className="mp-draft__attach-head">
        {draft.shape_count} frozen scribble{draft.shape_count === 1 ? '' : 's'} · all text shown
      </span>
      <span className="mp-draft__attach-words">{words}</span>
    </div>
  )
}

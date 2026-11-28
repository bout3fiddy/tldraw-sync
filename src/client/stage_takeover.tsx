import { useEffect, useRef, useState } from 'react'
import { board_default_id, board_query } from '../shared/board_session'
import { delivery_summary, takeover_plan, type TakeoverPlan } from '../shared/takeover'
import { takeover_scope } from '../shared/takeover_scope'
import {
  credential_pattern,
  owner_pattern,
  whiteboard_path,
  whiteboard_protocol,
} from '../shared/whiteboard'
import { page_write } from './page_generation'

// Read only a fixed-size private key chosen by the operator. Never send it, display it, or
// store it in browser storage. The proof is for one exact action on this board.
async function operator_proof(file: File, scope: string) {
  if (file.size !== 64) throw Error('Choose takeover.key from this Mac’s board data directory.')

  const key = await file.text()

  if (!credential_pattern.test(key)) throw Error('Invalid operator key file.')

  const bytes = new TextEncoder()
  const signer = await crypto.subtle.importKey(
    'raw',
    bytes.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signed = await crypto.subtle.sign('HMAC', signer, bytes.encode(scope))
  return Array.from(new Uint8Array(signed), (n) => n.toString(16).padStart(2, '0')).join('')
}

async function assignment(target: string, file: File, owner: string, plan?: TakeoverPlan) {
  if (!owner_pattern.test(owner)) throw Error('Enter the exact incoming host id.')

  const scope = takeover_scope(plan ? 'attach' : 'inspect', target, owner, plan?.revision ?? '')
  const proof = await operator_proof(file, scope)
  const action = plan ? 'stage-attach' : 'stage-inspect'
  const confirmation = plan
    ? {
        workflow_version: 1,
        revision: plan.revision,
        leave: plan.leave,
        displace: plan.displace,
        interrupt: plan.recovery,
      }
    : {}
  const reply = await page_write(`${whiteboard_path}${action}?${board_query(target)}`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${proof}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      protocol: whiteboard_protocol,
      session: target,
      owner,
      ...confirmation,
    }),
  })

  if (reply.status === 403) throw Error('Not authorized. Choose this Mac’s current takeover.key.')

  if (reply.status === 409) {
    const { code } = await reply.json()

    if (code === 'already_bound') throw Error('This host is already assigned to this board.')

    if (code === 'binding_archive_full') {
      throw Error('Move obsolete files out of the bindings folder.')
    }

    throw Error('Assignment changed. Inspect again before confirming.')
  }

  if (!reply.ok) throw Error('No confirmation. Check the assignment before retrying.')

  return reply.json()
}

export function StageTakeover({ session }: { session: string }) {
  const [open, set_open] = useState(false)

  if (
    session === board_default_id ||
    !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  )
    return null

  return (
    <div className="pair__frame">
      <button
        className="takeover__open"
        title="Move a host here"
        aria-label="Move a host here"
        onClick={() => set_open(true)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M14 4h6v16h-6M3 12h12m-5-5 5 5-5 5" />
        </svg>
      </button>
      {open && <TakeoverDialog target={session} close={() => set_open(false)} />}
    </div>
  )
}

function use_takeover(target: string) {
  const [file, set_file] = useState<File | null>(null)
  const [owner, set_owner] = useState('')
  const [review, set_review] = useState<TakeoverPlan | null>(null)
  const [busy, set_busy] = useState(false)
  const [notice, set_notice] = useState('')
  const [saved, set_saved] = useState(false)

  async function submit() {
    if (busy || !file) return

    set_busy(true)
    set_notice('')

    try {
      const result = await assignment(target, file, owner, review ?? undefined)

      if (review) {
        if (
          result.session !== target ||
          result.owner !== owner ||
          result.revision !== review.revision
        )
          throw Error('Inspect the assignment again.')

        set_saved(true)
        set_notice(`Host moved. Private binding: BOARD_DATA_DIR/bindings/${result.revision}.json`)
        set_file(null)
        set_review(null)
      } else {
        if (!takeover_plan(result, target)) throw Error('Cannot verify this plan. Inspect again.')

        set_review(result)
      }
    } catch (error) {
      set_review(null)
      set_notice(
        error instanceof SyntaxError
          ? 'Invalid board response.'
          : error instanceof Error
            ? error.message
            : 'Inspect again.',
      )
    } finally {
      set_busy(false)
    }
  }

  return { file, set_file, owner, set_owner, review, busy, notice, saved, submit }
}

function TakeoverDialog({ target, close }: { target: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { file, set_file, owner, set_owner, review, busy, notice, saved, submit } =
    use_takeover(target)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="takeover"
      aria-label="Move a host here"
      onCancel={(event) => {

        // Selecting the same file again also fires cancel, but does not dismiss the dialog.
        if (event.target !== event.currentTarget) return

        event.preventDefault()

        if (!busy) close()
      }}
    >
      <h2>Move a host here</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {!saved && (
          <fieldset disabled={busy || !!review} hidden={!!review}>
            <legend>Local operator</legend>
            <label>
              Incoming host id{' '}
              <input
                value={owner}
                maxLength={128}
                required
                onChange={(e) => set_owner(e.target.value)}
              />
            </label>
            <label>
              Operator key (takeover.key){' '}
              <input type="file" onChange={(e) => set_file(e.target.files?.[0] ?? null)} />
            </label>
          </fieldset>
        )}
        {review && <Confirmations owner={owner} plan={review} />}
        {notice && <p role="status">{notice}</p>}
        <div className="takeover__actions">
          <button type="button" disabled={busy} onClick={close}>
            {saved ? 'Close' : 'Cancel'}
          </button>
          {!saved && (
            <button disabled={!file || busy}>{review ? 'Confirm move' : 'Inspect'}</button>
          )}
        </div>
      </form>
    </dialog>
  )
}

function Confirmations({ owner, plan }: { owner: string; plan: TakeoverPlan }) {
  const changes = [
    `Assign ${owner} to ${plan.session}.`,
    plan.leave ? `Leave ${plan.leave} without a host.` : 'Leave no board.',
    plan.displace ? `Displace ${plan.displace}.` : 'Displace no host.',
    plan.recovery ? 'Interrupt exposed unfinished deliveries without replay.' : 'Interrupt none.',
  ]
  return (
    <fieldset>
      <legend>Confirm this assignment</legend>
      {plan.deliveries.map((row) => (
        <p key={row.session}>{delivery_summary(row)}</p>
      ))}
      {plan.interrupted.length > 0 && (
        <details>
          <summary>Interrupted deliveries ({plan.interrupted.length})</summary>
          <ul>
            {plan.interrupted.map((item) => (
              <li key={`${item.session}:${item.id}`}>
                {item.session} · {item.id} · {item.state}
              </li>
            ))}
          </ul>
        </details>
      )}
      {changes.map((change) => (
        <label key={change}>
          <input type="checkbox" required />
          {change}
        </label>
      ))}
      <small>Private binding: BOARD_DATA_DIR/bindings/{plan.revision}.json</small>
    </fieldset>
  )
}

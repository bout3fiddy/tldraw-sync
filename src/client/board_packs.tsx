// A board's packs: the crafts its agents are taught. Each pack kept on the computer is a line
// with a tick, as a choice in Settings is; one the list names and the computer does not keep
// says Get, which fetches it and gives it to this board; one with a newer release says so
// under its line. Opened from the board's menu, over the page; Escape or Done puts it away.

import { useEffect, useId, useRef, useState } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import type { PackShown } from '../shared/pack'
import { icon_check_small } from './icons'
import { pack_get, pack_give, packs_check, packs_read, type Packs } from './packs_data'
import './settings_page.css'

type Props = { session: BoardSession; onClose: () => void }

// The packs, which of them is being fetched, and what the computer last said went wrong.
type Sheet = { packs: readonly PackShown[] | null; busy: string | null; said: string | null }

function use_packs(session: string) {
  const [sheet, sheet_set] = useState<Sheet>({ packs: null, busy: null, said: null })
  // An answer changes what is shown, and never whether a fetch is under way: only the fetch
  // itself ends that.
  const taken = (answer: Packs | string) =>
    sheet_set((was) =>
      typeof answer === 'string'
        ? { ...was, said: answer }
        : { ...was, packs: answer.packs, said: null },
    )

  // What is kept is shown at once; the list is read again behind it, for what is new.
  useEffect(() => {
    let stopped = false
    const settle = (answer: Packs | string) => {
      if (!stopped) taken(answer)
    }
    void packs_read(session).then((kept) => {
      settle(kept)
      return packs_check(session).then(settle)
    })
    return () => {
      stopped = true
    }
  }, [session])

  const give = (name: string, on: boolean) => void pack_give(session, name, on).then(taken)
  const get = async (pack: PackShown) => {
    sheet_set((was) => ({ ...was, busy: pack.name, said: null }))
    const got = await pack_get(session, pack.name)
    const fresh = typeof got !== 'string' && pack.version === null
    taken(fresh ? await pack_give(session, pack.name, true) : got)
    sheet_set((was) => ({ ...was, busy: null }))
  }
  return { sheet, give, get }
}

export function BoardPacks({ session, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { sheet, give, get } = use_packs(session.id)
  const id = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="rail__confirm board-packs"
      aria-labelledby={id}
      onCancel={onClose}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h3 id={id}>{board_label(session)}</h3>
      <p className="board-packs__about">Packs teach this board's agents a craft.</p>
      {sheet.packs !== null && (
        <ul className="settings__list" aria-label="Packs">
          {sheet.packs.map((pack) => (
            <PackLine key={pack.name} pack={pack} busy={sheet.busy} give={give} get={get} />
          ))}
        </ul>
      )}
      {sheet.packs?.length === 0 && sheet.said === null && (
        <p className="board-packs__about">None yet.</p>
      )}
      <p className="settings__kept" role="status" data-state="not">
        {sheet.said}
      </p>
      <div className="rail__confirm-buttons">
        <button className="rail__new" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  )
}

type LineProps = {
  pack: PackShown
  busy: string | null
  give: (name: string, on: boolean) => void
  get: (pack: PackShown) => void
}

function PackLine({ pack, busy, give, get }: LineProps) {
  const kept = pack.version !== null
  const newer = kept && pack.latest !== null && pack.latest !== pack.version
  const fetching = busy === pack.name
  const words = (
    <span className="board-packs__words">
      <span className="settings__row-name">{pack.name}</span>
      <span className="board-packs__says">{pack.about}</span>
    </span>
  )
  return (
    <li className="board-packs__pack">
      {kept ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={pack.on}
          className="settings__row"
          onClick={() => give(pack.name, !pack.on)}
        >
          {words}
          <span className="settings__row-value">{pack.version}</span>
          <span className="settings__row-end" data-tick="true">
            {pack.on && icon_check_small}
          </span>
        </button>
      ) : (
        <button
          type="button"
          className="settings__row"
          aria-label={`Get ${pack.name}`}
          disabled={busy !== null}
          onClick={() => get(pack)}
        >
          {words}
          <span className="board-packs__act">{fetching ? 'Getting' : 'Get'}</span>
        </button>
      )}
      {newer && (
        <button
          type="button"
          className="board-packs__act board-packs__newer"
          disabled={busy !== null}
          onClick={() => get(pack)}
        >
          {fetching ? 'Updating' : `Update to ${pack.latest}`}
        </button>
      )}
    </li>
  )
}

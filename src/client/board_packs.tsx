// A board's packs: which crafts its agents are taught. A pack this computer keeps is a line
// with a switch; one it does not keep yet says Get, which fetches it and switches it on here.
// Opened from the board's menu: over the page on an iPad, from the foot of the screen on a
// phone. Escape, Done or a touch outside puts it away; All packs goes to Packs.

import { useEffect, useId, useRef } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import { path_packs } from './home_place'
import { PackFailed, PackMore, PacksStatus, PackWords } from './packs_page'
import { use_packs } from './packs_use'
import './settings_page.css'

type Props = { session: BoardSession; onClose: () => void }

// Packs is a place of the app, at an address of its own: going there is a step in the page's
// history, which the app follows as it follows Back.
function packs_go(): void {
  window.history.pushState(null, '', path_packs)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function BoardPacks({ session, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const asked = use_packs(session.id)
  const { seen, give } = asked
  // Those kept come first, with their switches; then those there are to get.
  const kept = seen.packs?.filter((pack) => pack.version !== null) ?? []
  const more = seen.packs?.filter((pack) => pack.version === null) ?? []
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
      onClick={(event) => event.target === dialog.current && onClose()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="board-packs__sheet">
        <h3 id={id}>{board_label(session)}</h3>
        <p className="packs__lede">What its agents learn when they start</p>
        <ul className="settings__list board-packs__list" aria-label="Packs">
          {kept.map((pack) => (
            <li key={pack.name} className="packs__pack">
              <button
                type="button"
                role="switch"
                aria-checked={pack.on}
                aria-label={pack.title}
                className="settings__row"
                onClick={() => give(pack.name, !pack.on)}
              >
                <PackWords pack={pack} />
                <span className="settings__switch" aria-hidden="true" />
              </button>
              <PackFailed pack={pack} seen={seen} />
            </li>
          ))}
          {more.map((pack) => (
            <PackMore key={pack.name} pack={pack} asked={asked} />
          ))}
        </ul>
        <PacksStatus seen={seen} />
        <div className="board-packs__foot">
          <a
            className="packs__act"
            data-quiet
            href={path_packs}
            onClick={(event) => {
              event.preventDefault()
              onClose()
              packs_go()
            }}
          >
            All packs
          </a>
          <button type="button" className="packs__act board-packs__done" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  )
}

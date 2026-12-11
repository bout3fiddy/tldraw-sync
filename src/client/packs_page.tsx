// Packs: the crafts this computer can teach its boards' agents. Those it keeps come first, each
// with how many boards are given it, and under it its version, a newer release to take, and
// Remove; then those the list names that it does not keep yet, each with Get. Which board is
// given which is the board's own, in its menu.

import { useState } from 'react'
import type { PackShown } from '../shared/pack'
import { use_packs, type PacksAsked, type PacksSeen } from './packs_use'
import { Section, SettingsFrame } from './settings_parts'
import './settings_page.css'

export function PacksPage({ onHome }: { onHome: () => void }) {
  const asked = use_packs(null)
  const { seen } = asked
  const kept = seen.packs?.filter((pack) => pack.version !== null) ?? []
  const more = seen.packs?.filter((pack) => pack.version === null) ?? []
  return (
    <SettingsFrame title="Packs" back="Home" onBack={onHome}>
      <div className="settings__column" data-alone="true">
        <p className="packs__lede">Each one teaches agents a craft.</p>
        {seen.packs !== null && (
          <Section name="On this computer">
            {kept.length === 0 && <p className="packs__none">None yet.</p>}
            <ul className="settings__list">
              {kept.map((pack) => (
                <PackKept key={pack.name} pack={pack} asked={asked} />
              ))}
            </ul>
          </Section>
        )}
        {more.length > 0 && (
          <Section name="More packs">
            <ul className="settings__list">
              {more.map((pack) => (
                <PackMore key={pack.name} pack={pack} asked={asked} />
              ))}
            </ul>
          </Section>
        )}
        <PacksStatus seen={seen} />
      </div>
    </SettingsFrame>
  )
}

// What is said of the packs as a whole: that the list is being read, or why it could not be.
export function PacksStatus({ seen }: { seen: PacksSeen }) {
  const failed = seen.failed?.name === null ? seen.failed.said : null
  return (
    <p className="packs__said" role="status" data-failed={failed !== null}>
      {failed ?? (seen.checking ? 'Looking for packs' : '')}
    </p>
  )
}

// What went wrong with one pack, said at that pack.
export function PackFailed({ pack, seen }: { pack: PackShown; seen: PacksSeen }) {
  if (seen.failed?.name !== pack.name) return null

  return (
    <p className="packs__said" role="alert" data-failed="true">
      {seen.failed.said}
    </p>
  )
}

export function PackWords({ pack }: { pack: PackShown }) {
  return (
    <span className="packs__words">
      <span className="packs__title">{pack.title}</span>
      <span className="packs__says">{pack.about}</span>
    </span>
  )
}

const boards_said = (boards: number) =>
  boards === 0 ? 'No board' : boards === 1 ? '1 board' : `${boards} boards`

type LineProps = { pack: PackShown; asked: PacksAsked }

function PackKept({ pack, asked }: LineProps) {
  const { seen, get, remove } = asked
  const [sure, sure_set] = useState(false)
  const newer = pack.latest !== null && pack.latest !== pack.version
  const mine = seen.busy === pack.name
  const idle = seen.busy === null
  return (
    <li className="packs__pack">
      <div className="settings__row" data-said="true">
        <PackWords pack={pack} />
        <span className="settings__row-value">{boards_said(pack.boards)}</span>
      </div>
      <div className="packs__under">
        <span className="packs__version">{pack.version}</span>
        {newer && !sure && (
          <button
            type="button"
            className="packs__act"
            disabled={!idle}
            onClick={() => get(pack.name)}
          >
            {mine ? 'Updating' : `Update to ${pack.latest}`}
          </button>
        )}
        {sure && <span className="packs__sure">{`Remove ${pack.title}?`}</span>}
        <button
          type="button"
          className="packs__act"
          data-quiet={!sure}
          aria-label={sure ? `Remove ${pack.title} from this computer` : `Remove ${pack.title}`}
          disabled={!idle}
          onClick={() => (sure ? remove(pack.name) : sure_set(true))}
        >
          Remove
        </button>
        {sure && (
          <button type="button" className="packs__act" data-quiet onClick={() => sure_set(false)}>
            Keep
          </button>
        )}
      </div>
      <PackFailed pack={pack} seen={seen} />
    </li>
  )
}

// A pack not kept yet: the whole line is Get.
export function PackMore({ pack, asked }: LineProps) {
  const { seen, get } = asked
  return (
    <li className="packs__pack">
      <button
        type="button"
        className="settings__row"
        aria-label={`Get ${pack.title}`}
        disabled={seen.busy !== null}
        onClick={() => get(pack.name)}
      >
        <PackWords pack={pack} />
        <span className="packs__act">{seen.busy === pack.name ? 'Getting' : 'Get'}</span>
      </button>
      <PackFailed pack={pack} seen={seen} />
    </li>
  )
}

// The devices that may open the boards, and pairing one more. Each paired device is a line: what
// it is, and when it was last here. Any other device can be forgotten from here, after which its
// link opens nothing. Pairing shows a code to scan, good for a few minutes, and its link to copy.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ConfirmDelete } from './confirm_delete'
import { ago_words } from './home_latest'
import {
  icon_check_small,
  icon_close_small,
  icon_computer,
  icon_copy,
  icon_phone,
  icon_tablet,
} from './icons'
import { QrCode } from './qr_code'
import {
  device_forget,
  device_kind,
  device_name_own,
  devices_read,
  pair_code,
  pair_link,
  qr_modules,
  type Device,
  type PairCode,
} from './settings_data'
import { OpenRow, Section, SettingsFrame } from './settings_parts'
import { text_copy } from './text_copy'

const kind_icons = { phone: icon_phone, tablet: icon_tablet, computer: icon_computer }
const devices_poll_ms = 5000

// The paired devices, read again every few seconds, so one just paired appears while the
// person still holds it. A device with no name of its own is given one first.
function use_devices(): [readonly Device[] | null, () => void] {
  const [devices, devices_set] = useState<readonly Device[] | null>(null)
  const [asked, asked_set] = useState(0)
  useEffect(() => {
    let stopped = false
    const read = async () => {
      let listed = await devices_read()

      if (listed !== null && (await device_name_own(listed))) listed = await devices_read()

      if (!stopped && listed !== null) devices_set(listed)
    }
    void read()
    const timer = window.setInterval(() => void read(), devices_poll_ms)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [asked])
  return [devices, useCallback(() => asked_set((count) => count + 1), [])]
}

const seen_words = (seen_ms: number, now_ms: number) =>
  seen_ms > 0 ? ago_words(seen_ms, now_ms) : ''

export function DevicesSection({ onPair }: { onPair: () => void }) {
  const [devices, reload] = use_devices()
  const [leaving, leaving_set] = useState<Device | null>(null)
  const now_ms = Date.now()
  const forget = async (device: Device) => {
    leaving_set(null)
    await device_forget(device.id)
    reload()
  }

  // A page that is no paired device, the Mac's own browser, is told of none and pairs none.
  if (devices === null) return null

  return (
    <Section name="Devices">
      <ul className="settings__list">
        {devices.map((device) => (
          <li key={device.id} className="settings__row" data-said="true">
            <span className="settings__row-icon">{kind_icons[device_kind(device.name)]}</span>
            <span className="settings__row-name">{device.name}</span>
            <span className="settings__row-value">
              {device.this ? 'This device' : seen_words(device.seen_ms, now_ms)}
            </span>
            {!device.this && (
              <button
                type="button"
                className="settings__forget"
                aria-label={`Forget ${device.name}`}
                onClick={() => leaving_set(device)}
              >
                {icon_close_small}
              </button>
            )}
          </li>
        ))}
      </ul>
      <OpenRow name="Pair a device" onOpen={onPair} />
      {leaving !== null && (
        <ConfirmDelete
          title={`Forget ${leaving.name}?`}
          said="It opens no board until it is paired again."
          action="Forget"
          onCancel={() => leaving_set(null)}
          onConfirm={() => void forget(leaving)}
        />
      )}
    </Section>
  )
}

// A code is asked for once, when the page opens: each one made takes one of the few places the
// Mac keeps for codes.
function use_pair_code(): PairCode | null | undefined {
  const [code, code_set] = useState<PairCode | null>()
  useEffect(() => {
    let stopped = false
    void pair_code().then((made) => {
      if (!stopped) code_set(made)
    })
    return () => {
      stopped = true
    }
  }, [])
  return code
}

const clock_words = (at_ms: number) =>
  new Date(at_ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function PairPage({ link, onBack }: { link: string | null; onBack: () => void }) {
  const made = use_pair_code()
  const address = made ? pair_link(link, made.code) : null
  const modules = useMemo(() => (address === null ? null : qr_modules(address)), [address])
  const [copied, copied_set] = useState(false)
  const copy = async () => {
    if (address !== null && (await text_copy(address))) copied_set(true)
  }
  return (
    <SettingsFrame title="Pair a device" back="Settings" onBack={onBack}>
      <div className="settings__pair">
        <div className="settings__code">
          {modules !== null && <QrCode modules={modules} />}
          {made === null && <p className="settings__refusal">No code. Go back and try again.</p>}
        </div>
        {made && (
          <>
            <p className="settings__pair-said">
              Scan with its camera. Good until {clock_words(made.until_ms)}.
            </p>
            <button type="button" className="settings__press" onClick={() => void copy()}>
              {copied ? icon_check_small : icon_copy} {copied ? 'Copied' : 'Copy link'}
            </button>
          </>
        )}
      </div>
    </SettingsFrame>
  )
}

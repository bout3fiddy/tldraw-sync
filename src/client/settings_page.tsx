// Settings: what the person tells every agent, how each agent asks before it acts, the devices
// that may open the boards, and this Mac's voice, chime and address. Plain lists: a row says
// what a thing is set to and opens the few choices for it. The only field is the prompt's.

import { useCallback, useEffect, useState } from 'react'
import { chime_on, chime_set } from './chime'
import { icon_check_small, icon_copy, icon_update } from './icons'
import {
  asks_words,
  hear_words,
  prompt_length_max,
  settings_read,
  write,
  type AgentSet,
  type Asks,
  type Hear,
  type Settings,
} from './settings_data'
import { DevicesSection, PairPage } from './settings_devices'
import {
  Choices,
  KeptField,
  OpenRow,
  SaidRow,
  Section,
  SettingsFrame,
  SwitchRow,
} from './settings_parts'
import { text_copy } from './text_copy'
import { update_waits, use_update, type Update } from './update_data'
import './settings_page.css'
import { Button } from './button'
import { use_features } from './features_data'
import { use_profile_name } from './multiplayer_data'
import { PersonDisc } from './multiplayer_owner'
import { person_name_length_max } from '../shared/multiplayer'

type View = { at: 'top' } | { at: 'agent'; name: string } | { at: 'voice' } | { at: 'pair' }
const top: View = { at: 'top' }

export function SettingsPage({ onHome }: { onHome: () => void }) {
  const [settings, reload] = use_settings()
  const flags = use_features()
  const mp_on = flags?.multiplayer === true
  const profile = use_profile_name(mp_on)
  const [view, view_set] = useState<View>(top)
  const back = () => view_set(top)

  if (settings === null) return <SettingsFrame title="Settings" back="Home" onBack={onHome} />

  const agent = view.at === 'agent' ? settings.agents.find((one) => one.name === view.name) : null

  if (agent) return <AgentPage agent={agent} onBack={back} onKept={reload} />

  if (view.at === 'voice') {
    return <VoicePage hear={settings.voice.hear} onBack={back} onKept={reload} />
  }

  if (view.at === 'pair') return <PairPage link={settings.link} onBack={back} />

  return (
    <SettingsFrame title="Settings" back="Home" onBack={onHome}>
      <div className="settings__columns">
        <div className="settings__column">
          {mp_on && profile.loaded && <NameSection profile={profile} />}
          <Section name="System prompt">
            <KeptField
              label="System prompt"
              placeholder="What every agent should know"
              length_max={prompt_length_max}
              kept={settings.prompt}
              save={(text) => write('/api/settings/prompt', { text })}
            />
          </Section>
          <Section name="Agents">
            <div className="settings__list">
              {settings.agents.map(({ name, model, permissions }) => (
                <OpenRow
                  key={name}
                  name={name}
                  value={[model, asks_words[permissions]].filter(Boolean).join(' · ')}
                  onOpen={() => view_set({ at: 'agent', name })}
                />
              ))}
            </div>
          </Section>
        </div>
        <div className="settings__column">
          <DevicesSection onPair={() => view_set({ at: 'pair' })} />
          <MacSection settings={settings} onVoice={() => view_set({ at: 'voice' })} />
        </div>
      </div>
    </SettingsFrame>
  )
}

// Your name, one line, and how a guest sees it beside the disc they meet you by.
function NameSection({ profile }: { profile: ReturnType<typeof use_profile_name> }) {
  return (
    <Section name="Your name">
      <KeptField
        label="Your name"
        placeholder="How guests see you"
        length_max={person_name_length_max}
        kept={profile.name}
        save={profile.save}
        one_line
        shown={(name) =>
          name.trim() !== '' && (
            <p className="settings__seen">
              Guests see you as
              <PersonDisc name={name.trim()} owner />
              <strong>{name.trim()}</strong>
            </p>
          )
        }
      />
    </Section>
  )
}

// The settings as the Mac has them, and a way to read them again after one is changed.
function use_settings(): [Settings | null, () => void] {
  const [settings, settings_set] = useState<Settings | null>(null)
  const [asked, asked_set] = useState(0)
  useEffect(() => {
    let stopped = false
    void settings_read().then((read) => {
      if (!stopped && read !== null) settings_set(read)
    })
    return () => {
      stopped = true
    }
  }, [asked])
  return [settings, useCallback(() => asked_set((count) => count + 1), [])]
}

type AgentProps = { agent: AgentSet; onBack: () => void; onKept: () => void }

// One agent: how it asks before it acts, which the person chooses here, and its model and
// folder, which are said as its start on the Mac set them.
function AgentPage({ agent, onBack, onKept }: AgentProps) {
  const [refusal, refusal_set] = useState<string | null>(null)
  const choose = async (permissions: Asks) => {
    refusal_set(await write('/api/settings/agent', { name: agent.name, permissions }))
    onKept()
  }
  return (
    <SettingsFrame title={agent.name} back="Settings" onBack={onBack}>
      <div className="settings__column" data-alone="true">
        <Section name="Before it acts">
          <Choices
            name="Before it acts"
            chosen={agent.permissions}
            words={asks_words}
            onChoose={(value) => void choose(value)}
          />
          {refusal !== null && <p className="settings__refusal">{refusal}</p>}
        </Section>
        <Section name="Set on the computer">
          <div className="settings__list">
            <SaidRow name="Model" value={agent.model ?? 'Its own'} />
            <SaidRow name="Works in" value={agent.folder} />
          </div>
        </Section>
      </div>
    </SettingsFrame>
  )
}

type VoiceProps = { hear: Hear | null; onBack: () => void; onKept: () => void }

// Where recordings become words. A service needs its key, asked of the service before it is
// kept; the key is never shown again.
function VoicePage({ hear, onBack, onKept }: VoiceProps) {
  const [chosen, chosen_set] = useState<Hear | null>(hear)
  const [key, key_set] = useState('')
  const [refusal, refusal_set] = useState<string | null>(null)
  const keep = async (to: Hear, with_key?: string) => {
    const said = await write('/api/settings/voice', { hear: to, key: with_key })
    refusal_set(said)

    if (said === null) key_set('')

    onKept()
  }
  const choose = (to: Hear) => {
    chosen_set(to)
    refusal_set(null)

    if (to === 'here') void keep(to)
  }
  const service = chosen !== null && chosen !== 'here' && (chosen !== hear || key !== '')
  return (
    <SettingsFrame title="Voice heard by" back="Settings" onBack={onBack}>
      <div className="settings__column" data-alone="true">
        <Choices name="Voice heard by" chosen={chosen} words={hear_words} onChoose={choose} />
        {service && (
          <form
            className="settings__key"
            onSubmit={(event) => {
              event.preventDefault()
              void keep(chosen, key.trim())
            }}
          >
            <input
              className="settings__field"
              type="password"
              autoComplete="off"
              aria-label={`${hear_words[chosen]} key`}
              placeholder="Key"
              value={key}
              onChange={(event) => key_set(event.target.value)}
            />
            <Button
              kind="pill"
              type="submit"
              className="settings__press"
              disabled={key.trim() === ''}
            >
              Save
            </Button>
          </form>
        )}
        {refusal !== null && <p className="settings__refusal">{refusal}</p>}
      </div>
    </SettingsFrame>
  )
}

type MacProps = { settings: Settings; onVoice: () => void }

function MacSection({ settings, onVoice }: MacProps) {
  const [chime, chime_shown] = useState(chime_on)
  const [copied, copied_set] = useState(false)
  const { voice, version } = settings

  // The Mac's address as a paired device opens it: at Home. The bare address is the Mac's own
  // screen, which showed the person whichever board came first.
  const link = settings.link === null ? null : `${settings.link}/draw`
  const copy = async () => {
    if (link !== null && (await text_copy(link))) copied_set(true)
  }
  return (
    <Section name="This computer">
      <div className="settings__list">
        <OpenRow
          name="Voice heard by"
          value={voice.hear === null ? 'Not set' : hear_words[voice.hear]}
          onOpen={onVoice}
        />
        <SwitchRow
          name="Chime"
          on={chime}
          onSet={(on) => {
            chime_set(on)
            chime_shown(on)
          }}
        />
        {link !== null && (
          <Button kind="row" className="settings__row" onClick={() => void copy()}>
            <span className="settings__row-name">Link</span>
            <span className="settings__row-value">{link.replace('https://', '')}</span>
            <span className="settings__row-end" aria-label={copied ? 'Copied' : 'Copy link'}>
              {copied ? icon_check_small : icon_copy}
            </span>
          </Button>
        )}
        <SaidRow name="Version" value={version} />
        <UpdateRow />
      </div>
    </Section>
  )
}

// A newer release, and the press that updates the Mac to it; while it updates, what it is doing;
// after, that it did, or why it did not. Nothing at all when this Mac is on the latest.
function UpdateRow() {
  const { update, refusal, start } = use_update()
  const said = update_said(update, refusal)

  if (said === null) return null

  const lines = (
    <span className="settings__update-words">
      <span className="settings__update-name">{said.name}</span>
      <span className="settings__update-note">{said.note}</span>
    </span>
  )

  if (said.press) {
    return (
      <Button
        kind="row"
        className="settings__row settings__update"
        data-state="ready"
        onClick={() => void start()}
      >
        <span className="settings__row-icon">{icon_update}</span>
        {lines}
      </Button>
    )
  }

  return (
    <div className="settings__said settings__update" data-state={said.state} aria-live="polite">
      <span className="settings__row-icon">{update_icon(said.state)}</span>
      {lines}
    </div>
  )
}

type Said = { name: string; note: string; press: boolean; state: string }

function update_said(update: Update | null, refusal: string | null): Said | null {
  if (update === null) return null

  const { latest, state } = update

  if (state === 'updating') {
    const name = latest === null ? 'Updating' : `Updating to ${latest}`
    return { name, note: 'Getting it, then restarting the board.', press: false, state }
  }

  if (state === 'done') {
    const note = update.from === null ? 'Just now.' : `Just now, from ${update.from}.`
    return { name: 'Updated', note, press: false, state }
  }

  if (latest === null || latest === update.version) return null

  if (update.refused !== null) {
    return { name: `${latest} is out`, note: update.refused, press: false, state: 'refused' }
  }

  const note =
    refusal ?? (state === 'failed' && update.words !== null ? `Not updated: ${update.words}` : null)
  const name = `Update to ${latest}`
  const press = update_waits(update)
  return { name, note: note ?? 'The board restarts. Agents carry on.', press, state: 'ready' }
}

function update_icon(state: string) {
  if (state === 'done') return icon_check_small

  return state === 'updating' ? <Spinner /> : icon_update
}

// Under way, for as long as it takes: a quarter of a ring going round a faint one.
function Spinner() {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 2 }
  return (
    <svg className="settings__spinner" width="20" height="20" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="8" opacity="0.2" {...line} />
      <path d="M12 4a8 8 0 0 1 8 8" strokeLinecap="round" {...line} />
    </svg>
  )
}

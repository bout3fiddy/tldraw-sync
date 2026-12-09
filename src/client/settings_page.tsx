// Settings: what the person tells every agent, how each agent asks before it acts, the devices
// that may open the boards, and this Mac's voice, chime and address. Plain lists: a row says
// what a thing is set to and opens the few choices for it. The only field is the prompt's.

import { useCallback, useEffect, useState } from 'react'
import { chime_on, chime_set } from './chime'
import { icon_check_small, icon_copy } from './icons'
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
import './settings_page.css'

type View = { at: 'top' } | { at: 'agent'; name: string } | { at: 'voice' } | { at: 'pair' }
const top: View = { at: 'top' }

export function SettingsPage({ onHome }: { onHome: () => void }) {
  const [settings, reload] = use_settings()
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
        <Section name="Set on the Mac">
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
            <button type="submit" className="settings__press" disabled={key.trim() === ''}>
              Save
            </button>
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
    <Section name="This Mac">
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
          <button type="button" className="settings__row" onClick={() => void copy()}>
            <span className="settings__row-name">Link</span>
            <span className="settings__row-value">{link.replace('https://', '')}</span>
            <span className="settings__row-end" aria-label={copied ? 'Copied' : 'Copy link'}>
              {copied ? icon_check_small : icon_copy}
            </span>
          </button>
        )}
      </div>
      <p className="settings__version">tldraw-sync {version}</p>
    </Section>
  )
}

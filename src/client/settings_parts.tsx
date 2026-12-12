// The few pieces Settings is made of: a named section, a row that opens something, a row that
// is one of a few choices, a switch, and a page under Settings with its way back. Rows are
// plain lines of a list: a name, what it is set to, and a chevron or a tick.

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { icon_back, icon_check_small, icon_row_opens } from './icons'
import { Button } from './button'

export function Section({ name, children }: { name: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="settings__part" aria-labelledby={id}>
      <h2 className="settings__head" id={id}>
        {name}
      </h2>
      {children}
    </section>
  )
}

type RowProps = { name: string; value?: string; icon?: ReactNode; onOpen: () => void }

export function OpenRow({ name, value, icon, onOpen }: RowProps) {
  return (
    <Button kind="row" className="settings__row" onClick={onOpen}>
      {icon !== undefined && <span className="settings__row-icon">{icon}</span>}
      <span className="settings__row-name">{name}</span>
      {value !== undefined && <span className="settings__row-value">{value}</span>}
      <span className="settings__row-end">{icon_row_opens}</span>
    </Button>
  )
}

// A line that only says something: a name and what it is.
export function SaidRow({ name, value }: { name: string; value: string }) {
  return (
    <div className="settings__said">
      <span className="settings__row-name">{name}</span>
      <span className="settings__row-value">{value}</span>
    </div>
  )
}

type ChoiceProps<Value extends string> = {
  name: string
  chosen: Value | null
  words: Readonly<Record<Value, string>>
  onChoose: (value: Value) => void
}

// One of a few: the chosen one has the tick.
export function Choices<Value extends string>(props: ChoiceProps<Value>) {
  const { name, chosen, words, onChoose } = props
  const values = Object.keys(words) as Value[]
  return (
    <div className="settings__list" role="radiogroup" aria-label={name}>
      {values.map((value) => (
        <Button
          key={value}
          kind="row"
          role="radio"
          aria-checked={value === chosen}
          className="settings__row"
          onClick={() => onChoose(value)}
        >
          <span className="settings__row-name">{words[value]}</span>
          <span className="settings__row-end" data-tick="true">
            {value === chosen && icon_check_small}
          </span>
        </Button>
      ))}
    </div>
  )
}

type SwitchProps = { name: string; on: boolean; onSet: (on: boolean) => void }

export function SwitchRow({ name, on, onSet }: SwitchProps) {
  return (
    <Button
      kind="row"
      role="switch"
      aria-checked={on}
      className="settings__row"
      onClick={() => onSet(!on)}
    >
      <span className="settings__row-name">{name}</span>
      <span className="button__switch" aria-hidden="true" />
    </Button>
  )
}

type PageProps = { title: string; back: string; onBack: () => void; children?: ReactNode }

// A page of Settings, or Settings itself: its name, and the way back to where it came from.
export function SettingsFrame({ title, back, onBack, children }: PageProps) {
  return (
    <main className="settings" aria-label={title}>
      <header className="settings__top" data-back={back}>
        <Button kind="disc" className="settings__back" aria-label={back} onClick={onBack}>
          {icon_back}
        </Button>
        <h1 className="settings__title">{title}</h1>
      </header>
      {children}
    </main>
  )
}

const prompt_idle_ms = 900

type FieldProps = {
  label: string
  placeholder: string
  length_max: number
  kept: string

  // Keeps the words, given those they replace: null once kept, or why they were not.
  save: (text: string, base: string) => Promise<string | null>

  // A name is one line, and shows under it as others will see it.
  one_line?: boolean
  shown?: (text: string) => ReactNode
}

// Words the person writes for agents. They are kept a moment after the typing stops, and when
// the field is left; a tick says they are kept, and a refusal says why not.
export function KeptField(props: FieldProps) {
  const { label, placeholder, length_max, kept, save: keep } = props
  const [text, text_set] = useState(kept)
  const [state, state_set] = useState<'kept' | 'typed' | string>('kept')
  const saved = useRef(kept)
  const latest = useRef(kept)
  const save = useCallback(async () => {
    const words = latest.current

    if (words === saved.current) return

    const refusal = await keep(words, saved.current)

    if (refusal === null) saved.current = words

    if (latest.current === words) state_set(refusal ?? 'kept')
  }, [keep])
  useEffect(() => {
    if (state !== 'typed') return

    const timer = window.setTimeout(() => void save(), prompt_idle_ms)
    return () => window.clearTimeout(timer)
  }, [text, state, save])
  return (
    <div className="settings__prompt">
      {props.one_line ? (
        <input
          className="settings__field"
          aria-label={label}
          placeholder={placeholder}
          maxLength={length_max}
          value={text}
          onChange={(event) => {
            latest.current = event.target.value
            text_set(event.target.value)
            state_set('typed')
          }}
          onKeyDown={(event) => event.key === 'Enter' && void save()}
          onBlur={() => void save()}
        />
      ) : (
        <textarea
          className="settings__field"
          aria-label={label}
          placeholder={placeholder}
          maxLength={length_max}
          value={text}
          onChange={(event) => {
            latest.current = event.target.value
            text_set(event.target.value)
            state_set('typed')
          }}
          onBlur={() => void save()}
        />
      )}
      {props.shown?.(text)}
      <p className="settings__kept" role="status" data-state={state === 'kept' ? 'kept' : 'not'}>
        {state === 'kept' && saved.current !== kept && <>{icon_check_small} Saved</>}
        {state !== 'kept' && state !== 'typed' && state}
      </p>
    </div>
  )
}

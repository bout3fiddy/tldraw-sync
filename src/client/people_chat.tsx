// The people's chat: what the board's people say to one another, which no agent hears. It is
// drawn as the board's chat is: one's own words on the green slip, the others' on the blotter
// under their names, and the chat's own well to write in. The owner reaches it from the list of
// chats; a guest has only it. Words from a guest are shown as words: nothing in them is a link
// or a place on the canvas.

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { assert } from '../shared/assert'
import { Button } from './button'
import { icon_lock, icon_send } from './icons'
import { plain_text_line_break, use_plain_text } from './plain_text'

export type PeopleLine = {
  readonly key: string
  readonly mine: boolean
  readonly name: string
  readonly guest: boolean
  readonly text: string
  readonly at_ms: number

  // Under one's own words: what became of them, and what can still be done.
  readonly label?: string
  readonly receipt?: string
  readonly undo?: { readonly word: string; readonly run: () => void }
}

export function PeopleThread({ lines, rules }: { lines: readonly PeopleLine[]; rules: string }) {
  const log = useRef<HTMLOListElement>(null)
  // The newest words are kept in sight, as the chat keeps them.
  useLayoutEffect(() => {
    const scroller = log.current?.closest<HTMLElement>('.chat__scroll')
    scroller?.scrollTo({ top: scroller.scrollHeight })
  }, [lines.length])
  return (
    <div className="chat__lane mp-people">
      <p className="mp-rules">
        {icon_lock}
        <span>{rules}</span>
      </p>
      {lines.length === 0 && <p className="mp-quiet">Nothing said yet.</p>}
      <ol ref={log} className="chat__log" role="log" aria-label="People messages">
        {lines.map((line) =>
          line.mine ? <Mine key={line.key} line={line} /> : <Said key={line.key} line={line} />,
        )}
      </ol>
    </div>
  )
}

function Mine({ line }: { line: PeopleLine }) {
  return (
    <li className="chat__mine">
      <div className="chat__slip">
        {line.label && <span className="chat__sketch mp-slip-label">{line.label}</span>}
        <p className="chat__words">{line.text}</p>
      </div>
      {(line.receipt || line.undo) && (
        <div className="chat__receipt">
          {line.receipt && <span>{line.receipt}</span>}
          {line.undo && (
            <Button kind="quiet" onClick={line.undo.run}>
              {line.undo.word}
            </Button>
          )}
        </div>
      )}
    </li>
  )
}

function Said({ line }: { line: PeopleLine }) {
  return (
    <li className="mp-said" data-guest={line.guest}>
      <span className="mp-said__who">{line.name}</span>
      <div className="mp-said__slip">
        <p className="chat__words">{line.text}</p>
      </div>
    </li>
  )
}

type ComposerProps = {
  hint: string
  label: string
  send: (text: string) => Promise<string | null>

  // A line under the well: what the words are for, and a word to change it.
  under?: ReactNode
}

// The chat's own well, for words alone: no pictures, voice or names to address, since only
// people read these. Enter sends, as it does in the chat.
export function PeopleComposer({ hint, label, send, under }: ComposerProps) {
  const [text, text_set] = useState('')
  const [busy, busy_set] = useState(false)
  const [refusal, refusal_set] = useState<string | null>(null)
  const box = use_plain_text(text, text_set, busy)
  const ready = text.trim() !== '' && !busy
  const go = async () => {
    if (!ready) return

    busy_set(true)
    const refused = await send(text.trim())
    busy_set(false)
    refusal_set(refused)

    if (refused === null) text_set('')
  }
  assert(hint.length > 0 && label.length > 0, 'the well says what it is for')
  return (
    <div className="chat__foot">
      <div className="chat__lane">
        <div className="chat__composer" data-ready={ready}>
          <div className="chat__plate">
            <div className="chat__field-box mp-field-box">
              {text === '' && (
                <span className="chat__hint" aria-hidden="true">
                  {hint}
                </span>
              )}
              <div
                {...box}
                className="chat__field"
                role="textbox"
                aria-multiline="true"
                aria-label={label}
                aria-placeholder={hint}
                aria-readonly={busy}
                contentEditable="plaintext-only"
                onKeyDown={(event) => enter_sends(event, busy, () => void go())}
              />
            </div>
            <Button
              kind="send"
              className="chat__send"
              aria-label="Send"
              disabled={!ready}
              onClick={() => void go()}
            >
              {icon_send}
            </Button>
          </div>
        </div>
        {refusal && (
          <p className="chat__caption" role="status">
            {refusal}
          </p>
        )}
        {under && <div className="mp-under">{under}</div>}
      </div>
    </div>
  )
}

// Enter sends, as it does in the chat; with Shift or Alt, or while a word is being composed,
// it does not.
function enter_sends(event: KeyboardEvent<HTMLDivElement>, busy: boolean, go: () => void) {
  event.stopPropagation()

  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return

  if (plain_text_line_break(event, busy)) return

  if (event.key !== 'Enter' || event.shiftKey || event.altKey) return

  event.preventDefault()
  go()
}

// Who are here, as a list of names is said: "Sam", "Sam and Alex", "Sam, Alex and Jo".
export function names_said(names: readonly string[]): string {
  assert(names.length > 0, 'someone is named')
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

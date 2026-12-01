// A single attachment slot stays beside the field, never over its text.
// Typing never reaches the canvas shortcuts. Only a confirmed send clears the words.

import { useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { ChatAttachment, use_attachment, type Attachment } from './chat_attachment'
import { picture_among } from './picture_attach'
import type { ChatProps } from './chat_pane'
import { composer_ready } from './chat_state'
import { icon_send } from './icons'

export const composer_field_id = 'chat-field'
const caption_id = 'chat-caption'

const lost_text = {
  draw:
    'Lost the Mac. Your words are kept on this iPad. Send again when it is back: ' +
    'nothing is sent twice.',
  stage: 'The board has stopped. Your words are kept here until it is back.',
} as const

export function ChatComposer(props: ChatProps) {
  const { composer, composer_props, role } = props
  const ready = composer_ready(composer, composer_props)
  const attachment = use_attachment(props)
  const drop = use_picture_drop(attachment)
  const caption = caption_text(props)
  const send_key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation()

    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return

    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return

    event.preventDefault()

    if (ready) composer.send()
  }

  return (
    <div className="chat__foot">
      <div className="chat__lane">
        {!props.online && composer_props.linked && (
          <p className="chat__notice" role="status">
            {lost_text[role]}
          </p>
        )}
        <div
          className="chat__composer"
          data-sketch={!!composer.selection}
          data-ready={ready}
          data-dropping={drop.over}
          onKeyDown={(event) => event.stopPropagation()}
          {...drop.events}
        >
          <div className="chat__plate">
            <ChatAttachment {...props} attachment={attachment} />
            <Field {...props} captioned={!!caption} onPaste={drop.paste} onKeyDown={send_key} />
            <button
              type="button"
              className="chat__send"
              aria-label="Send"
              disabled={!ready}
              onClick={composer.send}
            >
              <span className="chat__send-plate">{icon_send}</span>
            </button>
          </div>
        </div>
        {caption && (
          <p id={caption_id} className="chat__caption" role="status">
            {caption}
          </p>
        )}
      </div>
    </div>
  )
}

type FieldProps = ChatProps & {
  captioned: boolean
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
}

// The mirror behind the field gives it the height of its words.
function Field(props: FieldProps) {
  const { composer, composer_props, captioned, onPaste, onKeyDown } = props
  return (
    <span className="chat__field-box">
      <span className="chat__mirror" aria-hidden="true">{`${composer.text} `}</span>
      <textarea
        id={composer_field_id}
        className="chat__field"
        aria-label="Message to agent"
        autoComplete="off"
        aria-describedby={captioned ? caption_id : undefined}
        placeholder={field_hint(props)}
        rows={1}
        value={composer.text}
        readOnly={composer.busy}
        disabled={!composer_props.linked || !composer.readable}
        onChange={(event) => composer.change(event.target.value)}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
      />
    </span>
  )
}

// A picture pasted into the field or dropped on the composer is attached, as one chosen from
// the menu is. Words pasted are words: only a clipboard that holds an image is taken.
function use_picture_drop(attachment: Attachment) {
  const [over, over_set] = useState(false)
  const carries_file = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const picked = picture_among(event.clipboardData.files)

    // A spreadsheet or a slide copies its words with a picture of them: the words are meant.
    if (picked === null || event.clipboardData.getData('text/plain') !== '') return

    event.preventDefault()
    void attachment.chosen(picked)
  }
  const events = {
    onDragOver: (event: DragEvent) => {
      if (!carries_file(event) || attachment.blocked) return

      event.preventDefault()
      over_set(true)
    },
    onDragLeave: () => over_set(false),
    onDrop: (event: DragEvent) => {
      over_set(false)

      if (!carries_file(event)) return

      event.preventDefault()
      void attachment.chosen(picture_among(event.dataTransfer.files))
    },
  }
  return { over, paste, events }
}

function field_hint({ title, linked, composer, online }: ChatProps): string {
  if (!online) return 'Reconnect to the Mac to chat here'

  if (!linked) return 'Link an agent on the Mac to chat here'

  if (!composer.readable) return 'Cannot read this board’s draft. Check the chat.'

  return `Message the agent about ${title}`
}

function caption_text({ composer, linked }: ChatProps): string | null {
  if (composer.refusal !== null) return `Not sent: ${composer.refusal}`

  if (!composer.stored) return 'This device cannot keep the draft. It stays while open.'

  if (composer.pending !== null) return 'One message is waiting above.'

  if (composer.busy) return 'Sending. The words stay until the Mac has them.'

  if (!linked) return 'Nothing is sent and nothing is queued for later.'

  return null
}

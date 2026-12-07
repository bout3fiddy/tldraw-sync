// A single attachment slot stays beside the field, never over its text.
// Typing never reaches the canvas shortcuts. Only a confirmed send clears the words.

import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react'
import type { CropDraft } from '../shared/chat_crop'
import { address_matches, address_set, addressed_to } from '../shared/addressed'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { ChatAttachment, use_attachment, type Attachment } from './chat_attachment'
import { use_voice, VoiceButton, VoiceTake, type Voice } from './chat_voice'
import { TalkDraft, use_talk_draft, type TalkDrafted } from './talk_card'
import { picture_among } from './picture_attach'
import { pictures_of } from './chat_delivery'
import type { ChatProps } from './chat_pane'
import { composer_ready } from './chat_state'
import { film_length, video_among, type Arriving } from './chat_film'
import type { VideoRef } from '../shared/chat_video'
import { icon_close_small, icon_film, icon_retry, icon_send } from './icons'

export const composer_field_id = 'chat-field'
const caption_id = 'chat-caption'

const lost_text = {
  draw:
    'Lost the Mac. Your words are kept on this iPad. Send again when it is back: ' +
    'nothing is sent twice.',
  stage: 'The board has stopped. Your words are kept here until it is back.',
} as const

export function ChatComposer(props: ChatProps) {
  const composer = use_lane_names(props)
  const { composer_props, role, chat } = props
  const ready = composer_ready(composer, composer_props)
  const attachment = use_attachment(props)
  const drop = use_picture_drop(attachment, composer.film.choose)
  const voice = use_voice(props)
  const talk = use_talk_draft(props)
  const caption = caption_text(props) ?? talk.caption ?? voice.caption
  const matches = address_matches(composer.text, chat.agents)
  const named = { ...props, composer }
  const names = use_name_keys(named, matches)
  const send_key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation()

    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return

    if (names.arrow(event)) return

    if (event.shiftKey || event.altKey || (event.key !== 'Enter' && event.key !== 'Tab')) return

    // A name being typed is finished first: the message is sent by the next Enter.
    if (matches.length > 0 && !composer.busy) {
      event.preventDefault()
      return composer.change(address_set(composer.text, chat.agents, matches[names.marked]!))
    }

    if (event.key === 'Tab') return

    event.preventDefault()
    enter_send(talk, voice, ready ? composer.send : null)
  }
  const taken = talk.held !== null || talk.live
  const field = { captioned: !!caption, taken, onKeyDown: send_key }

  return (
    <div className="chat__foot">
      <div className="chat__lane">
        {!props.online && composer_props.linked && (
          <p className="chat__notice" role="status">
            {lost_text[role]}
          </p>
        )}
        {matches.length > 0 && <Agents {...named} matches={matches} marked={names.marked} />}
        <TalkDraft talk={talk} />
        <div
          className="chat__composer"
          data-sketch={!!composer.selection}
          data-ready={ready}
          data-dropping={drop.over}
          onKeyDown={(event) => event.stopPropagation()}
          {...drop.events}
        >
          <Held {...props} voice={voice} />
          <div className="chat__plate">
            <ChatAttachment {...props} attachment={attachment} />
            <Field {...named} {...field} onPaste={drop.paste} />
            <Last {...props} voice={voice} talk={talk} ready={ready} />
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

// Enter sends all that is held as one message: the takes from the canvas lead it, a recording
// still open, or the take being recorded, is ended and goes with it, and the words go under
// them.
function enter_send(talk: TalkDrafted, voice: Voice, words_send: (() => void) | null): void {
  if (talk.held !== null || talk.live) return talk_send(talk, voice)

  if (voice.open && !voice.blocked) return voice.send()

  words_send?.()
}

// Takes go with a recording still open: it is ended and kept first, so all goes as one.
function talk_send(talk: TalkDrafted, voice: Voice): void {
  if (talk.blocked) return

  if (voice.open) return voice.kept_then(talk.send)

  talk.send()
}

// On a board with several agents, a name finished in the field chooses that agent's
// conversation: the name comes out of the words, and the chat turns to it. So an agent is
// still chosen from the keyboard, with @ or the arrow keys, and the field holds only words.
function use_lane_names({ composer, chat, lane, lane_set }: ChatProps): ChatProps['composer'] {
  if (lane === null) return composer

  const change = (text: string) => {
    const name = addressed_to(text, chat.agents)

    if (name === null) return composer.change(text)

    lane_set(name)
    composer.change(address_set(text, chat.agents, null))
  }
  return { ...composer, change }
}

// The controls after the field. The microphone is there while a recording is open, and
// whenever one could be started: beside takes, a picture, shapes or typed words, never beside
// a recording already held or a message on its way. Send is there once there is something to
// go, and takes an open recording with everything else.
type LastProps = ChatProps & { voice: Voice; talk: TalkDrafted; ready: boolean }

function Last({ composer, voice, talk, ready }: LastProps) {
  const words = composer.text.trim() !== ''
  const taken = talk.held !== null || talk.live
  const going = !!voice.held || !!composer.pending || composer.busy
  // The microphone stays beside words already typed: a message to one agent begins with its
  // name, and is spoken like any other.
  const speakable = voice.ability !== 'none' && (voice.open || !going)
  const filmed = !!composer.video || composer.film.arriving !== null
  const content =
    words || going || taken || !!composer.selection || !!composer.crop || filmed || voice.open
  const press = taken ? () => talk_send(talk, voice) : voice.open ? voice.send : composer.send
  const held_back = taken ? talk.blocked : voice.open ? voice.blocked : !ready
  return (
    <>
      {speakable && <VoiceButton voice={voice} />}
      {(content || !speakable) && (
        <button
          type="button"
          className="chat__send"
          aria-label={voice.open && !taken ? 'Send recording' : 'Send'}
          disabled={held_back}
          onClick={press}
        >
          <span className="chat__send-plate">{icon_send}</span>
        </button>
      )}
    </>
  )
}

// What is held for the message, each in rows of its own above the field: the pictures, a video
// and a recording.
function Held(props: ChatProps & { voice: Voice }) {
  return (
    <>
      <PictureRows {...props} />
      <VideoTake composer={props.composer} />
      <VoiceTake voice={props.voice} />
    </>
  )
}

// The pictures held for this message, each in its own row: seen whole, and let go from
// there. One alone is named by its size; several are also numbered.
// More rows than fit are scrolled, so the field stays on the screen above a keyboard, and
// the row just added is brought into view.
function PictureRows({ composer }: ChatProps) {
  const pictures = composer.crop ? pictures_of(composer) : pictures_of(composer.pending ?? {})
  const rows = useRef<HTMLDivElement>(null)
  const count = pictures.length
  useEffect(() => {
    if (rows.current) rows.current.scrollTop = rows.current.scrollHeight
  }, [count])

  if (count === 0) return null

  return (
    <div ref={rows} className="chat__takes">
      {pictures.map((crop, index) => (
        <PictureRow key={index} composer={composer} crop={crop} index={index} count={count} />
      ))}
    </div>
  )
}

type PictureRowProps = Pick<ChatProps, 'composer'> & {
  crop: CropDraft
  index: number
  count: number
}

function PictureRow({ composer, crop, index, count }: PictureRowProps) {
  const size = `${crop.width} × ${crop.height}`
  const label = count > 1 ? `Picture ${index + 1} of ${count} · ${size}` : `Picture · ${size}`
  return (
    <div className="chat__take chat__take--picture" role="group" aria-label={label}>
      <img src={`data:image/png;base64,${crop.png}`} alt="" />
      <span className="chat__take-label">{label}</span>
      <button
        type="button"
        className="chat__voice chat__voice--quiet"
        aria-label="Remove picture"
        disabled={composer.busy || !!composer.pending}
        onClick={() => composer.picture_remove(index)}
      >
        {icon_close_small}
      </button>
    </div>
  )
}

// The message's video, in a row of its own as a picture's is: a frame of it where this browser
// can play it, how far it has gone to the Mac while it goes, and why it did not get there.
function VideoTake({ composer }: Pick<ChatProps, 'composer'>) {
  const { arriving, frame_of, retry, remove } = composer.film
  const video = composer.video ?? composer.pending?.video

  if (arriving === null && video === undefined) return null

  const frame = arriving ? arriving.frame : frame_of(video!.sha256)
  const failed = arriving?.state === 'failed'
  const quiet = 'chat__voice chat__voice--quiet'
  return (
    <div
      className="chat__take chat__take--picture chat__take--video"
      role="group"
      aria-label="Video"
      data-state={arriving?.state ?? 'kept'}
    >
      <span className="chat__film">
        {frame && <img src={frame} alt="" />}
        <span className="chat__film-mark">{icon_film}</span>
      </span>
      <span className="chat__take-label" role={failed ? 'alert' : undefined}>
        {film_label(arriving, video)}
      </span>
      {arriving?.state === 'arriving' && (
        <progress className="chat__film-sent" max={1} value={arriving.progress} aria-label="Sent" />
      )}
      {failed && (
        <button type="button" className={quiet} aria-label="Send video again" onClick={retry}>
          {icon_retry}
        </button>
      )}
      <button
        type="button"
        className={quiet}
        aria-label="Remove video"
        disabled={composer.busy || !!composer.pending}
        onClick={remove}
      >
        {icon_close_small}
      </button>
    </div>
  )
}

function film_label(arriving: Arriving | null, video: VideoRef | undefined): string {
  if (arriving?.state === 'failed') return arriving.message

  if (arriving) return `Video · ${Math.round(arriving.progress * 100)}%`

  return video?.seconds === undefined ? 'Video' : `Video · ${film_length(video.seconds)}`
}

// The arrow keys choose among the names. With the list open, Down and Up move the mark that
// Enter takes; in an empty field they open the list, so an agent is chosen without typing @.
function use_name_keys({ composer, chat }: ChatProps, matches: readonly string[]) {
  const [mark, mark_set] = useState(0)
  const count = matches.length
  const marked = count === 0 ? 0 : Math.min(mark, count - 1)
  useEffect(() => {
    if (count === 0) mark_set(0)
  }, [count])
  const arrow = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    const plain = !(event.shiftKey || event.altKey || event.metaKey || event.ctrlKey)
    const opens = count === 0 && composer.text === '' && chat.agents.length > 1

    if (by === 0 || !plain || composer.busy || (count === 0 && !opens)) return false

    event.preventDefault()

    if (opens) {
      mark_set(0)
      composer.change('@')
    } else {
      mark_set((marked + by + count) % count)
    }
    return true
  }
  return { marked, arrow }
}

// The names an @ being typed could still become, as a list standing on the field, narrowed
// to what is typed. Enter takes the one marked, and a press takes the one pressed.
type AgentsProps = ChatProps & { matches: readonly string[]; marked: number }

function Agents({ chat, composer, matches, marked }: AgentsProps) {
  const choose = (name: string) => {
    composer.change(address_set(composer.text, chat.agents, name))
    document.getElementById(composer_field_id)?.focus()
  }
  return (
    <div className="chat__agents" role="group" aria-label="Send to" data-typing="true">
      {matches.map((name, index) => (
        <button
          key={name}
          type="button"
          className="chat__agent"
          data-next={index === marked}
          disabled={composer.busy}
          style={agent_tint(name, chat.agents)}
          onClick={() => choose(name)}
        >
          <AgentDisc name={name} agents={chat.agents} />
          {name}
        </button>
      ))}
    </div>
  )
}

type FieldProps = ChatProps & {
  captioned: boolean

  // A take from the canvas is held: it can go as it is, or with a line under it.
  taken: boolean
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
        placeholder={props.taken ? 'Add a line, or just send' : field_hint(props)}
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

// A picture or a video pasted into the field or dropped on the composer is attached, as one
// chosen from the menu is. Words pasted are words: only a clipboard that holds an image or a
// video is taken.
function use_picture_drop(attachment: Attachment, film: (video: File) => void) {
  const [over, over_set] = useState(false)
  const carries_file = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  const taken = (files: FileList) => {
    const picked = picture_among(files)
    const video = picked === null ? video_among(files) : null

    if (video !== null && !attachment.blocked) return film(video)

    void attachment.chosen(picked)
  }
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = event.clipboardData.files
    const held = picture_among(files) ?? video_among(files)

    // A spreadsheet or a slide copies its words with a picture of them: the words are meant.
    if (held === null || event.clipboardData.getData('text/plain') !== '') return

    event.preventDefault()
    taken(files)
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
      taken(event.dataTransfer.files)
    },
  }
  return { over, paste, events }
}

// The field's hint holds none of the person's own words: no agent's name and no board's title.
// The iPad's keyboard reads a field's hint for what it is for, and a hint naming an agent called
// Phone, or a board called Contacts, has it offer the person's own phone numbers or addresses
// over the field, whatever autocomplete says. The chip at the head says whom it goes to.
function field_hint({ linked, composer, online, chat, actions }: ChatProps): string {
  if (!online) return 'Reconnect to the Mac to chat here'

  if (!linked && actions && chat.startable.length > 0) return 'Start an agent to chat here'

  if (!linked) return 'Link an agent on the Mac to chat here'

  if (!composer.readable) return 'Cannot read this board’s draft. Check the chat.'

  return 'Message'
}

function caption_text({ composer, linked }: ChatProps): string | null {
  if (composer.refusal !== null) return `Not sent: ${composer.refusal}`

  if (!composer.stored) return 'This device cannot keep the draft. It stays while open.'

  if (composer.pending !== null) return 'One message is waiting above.'

  if (composer.busy) return 'Sending. The words stay until the Mac has them.'

  if (!linked) return 'Nothing is sent and nothing is queued for later.'

  return null
}

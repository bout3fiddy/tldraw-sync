import './chat_attachment.css'
import { AssertionError } from '../shared/assert'
import { useEffect, useRef, useState } from 'react'
import { useValue } from 'tldraw'
import { Paperclip } from '@phosphor-icons/react/dist/csr/Paperclip'
import { Crop } from '@phosphor-icons/react/dist/csr/Crop'
import { Selection } from '@phosphor-icons/react/dist/csr/Selection'
import { Image } from '@phosphor-icons/react/dist/csr/Image'
import { picture_draft, pictures_among, PictureError } from './picture_attach'
import { video_among } from './chat_film'
import { CropDialog } from './crop_dialog'
import { selection_preview } from './crop_capture'
import { pictures_count_max, type CropDraft } from '../shared/chat_crop'
import { pictures_full, pictures_of, selection_capture, SendError } from './chat_delivery'
import { icon_delete } from './icons'
import { Presence } from './motion'
import { plain_text_focus } from './plain_text'
import type { ChatProps } from './chat_pane'
import { Button } from './button'

export type Attachment = ReturnType<typeof use_attachment>

export function use_attachment(props: ChatProps) {
  const { composer, composer_props } = props
  const { editor, session } = composer_props
  const [panel, show] = useState<'menu' | 'inspect' | 'crop' | null>(null)
  const [error, fail] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const ticket = useRef(0)
  const editing = useRef(false)
  const count = useValue('attachable shapes', () => editor?.getSelectedShapeIds().length ?? 0, [
    editor,
  ])
  const { attached, picture, label, pictures_count } = attached_read(composer, count)
  const close = () => {
    ticket.current++
    show(null)
    fail('')
  }
  const finish = () => {
    close()
    requestAnimationFrame(() => {
      const field = editing.current
        ? root.current?.closest('.chat__composer')?.querySelector<HTMLElement>('.chat__field')
        : null

      if (field) return plain_text_focus(field)

      if (!editing.current) root.current?.querySelector('button')?.focus({ preventScroll: true })
    })
  }
  use_popover(panel === 'menu' || panel === 'inspect', root, ticket, close, finish)
  const select = async () => {
    if (!editor) return

    const current = ++ticket.current

    try {
      const selection = selection_capture(editor, session)
      const preview = await selection_preview(editor, selection)

      if (ticket.current !== current) return

      composer.attach({ selection, preview })
      finish()
    } catch (e) {
      if (e instanceof AssertionError) throw e

      if (ticket.current === current) fail(e instanceof Error ? e.message : 'Cannot attach shapes.')
    }
  }

  // Why a picture was not attached, said where the next choice is made.
  const refuse = (message: string) => {
    fail(message)
    show(attached ? 'inspect' : 'menu')
  }
  const room = pictures_count_max - pictures_count
  const picking = use_picture(props, ticket, { fail, finish, refuse, room })
  const toggle = () => {
    if (panel) return finish()

    editing.current = document.activeElement?.id === 'chat-field'

    // The Mac's screen only watches the canvas: a picture is all it has to attach.
    if (!attached && props.role !== 'draw') return picking.pick()

    show(attached ? 'inspect' : 'menu')
  }
  const state = { panel, root, show, finish, attached, label, toggle, picture, count }
  return { ...state, select, error, full: room <= 0, pictures_count, ...picking }
}

// What is attached, as the button shows and names it.
function attached_read(composer: ChatProps['composer'], count: number) {
  const { selection } = composer

  // While a message is being sent its pictures are the request's, and still shown here.
  const pictures = composer.crop ? pictures_of(composer) : pictures_of(composer.pending ?? {})
  const crop = pictures[0]
  const shapes = selection?.ids.length ?? count
  const picture = crop ? `data:image/png;base64,${crop.png}` : composer.preview
  const label = !crop
    ? `${shapes} selected ${shapes === 1 ? 'shape' : 'shapes'}`
    : pictures.length > 1
      ? `${pictures.length} pictures`
      : `Picture · ${crop.width} × ${crop.height}`
  return { attached: !!selection || !!crop, picture, label, pictures_count: pictures.length }
}

// A picture from this device: a screenshot, a photo, a file. The system's own picker opens,
// and what it returns is fitted and attached; the menu opens to say why if it cannot be.
function use_picture(
  { composer, composer_props }: ChatProps,
  ticket: React.MutableRefObject<number>,
  panel: {
    fail: (text: string) => void
    finish: () => void
    refuse: (text: string) => void
    room: number
  },
) {
  const file = useRef<HTMLInputElement>(null)
  const [preparing, prepare] = useState(false)
  // A picture may be attached while a recording is made or held: they go as one message.
  const blocked =
    !composer.readable || composer.busy || !!composer.pending || !composer_props.linked

  // One more picture, or the reason the message cannot carry it.
  const add = (picture: CropDraft) => {
    try {
      composer.picture_add(picture)
      panel.finish()
    } catch (e) {
      if (!(e instanceof SendError)) throw e

      panel.refuse(e.message)
    }
  }
  // Several may be chosen at once: as many as the message has room for are attached, in the
  // order chosen, and the menu says why the rest were not.
  const chosen = async (picked: readonly File[]) => {
    if (picked.length === 0 || blocked || preparing) return

    if (panel.room <= 0) return panel.refuse(pictures_full)

    const current = ++ticket.current
    prepare(true)
    panel.fail('')

    try {
      for (const one of picked.slice(0, panel.room)) {
        const draft = await picture_draft(one, composer_props.session)

        if (ticket.current !== current) return

        composer.picture_add(draft)
      }

      if (picked.length > panel.room) return panel.refuse(pictures_full)

      panel.finish()
    } catch (e) {
      if (!(e instanceof PictureError) && !(e instanceof SendError)) throw e

      if (ticket.current === current) panel.refuse(e.message)
    } finally {
      prepare(false)
    }
  }
  const pick = () => file.current?.click()

  // A video goes to the board at once, and is held for the message as it arrives.
  const filmed = (picked: File) => {
    if (blocked) return

    composer.film.choose(picked)
    panel.finish()
  }
  return { file, pick, chosen, filmed, add, preparing, blocked }
}

// A picture held for the message is seen in its own row: on the button the clip stays a clip.
export function ChatAttachment(props: ChatProps & { attachment: Attachment }) {
  const { composer, composer_props, role, attachment } = props
  const { editor, session } = composer_props
  const { root, panel, show, finish, attached, label, toggle, picture, count, select } = attachment
  const { error, file, pick, chosen, preparing, blocked, add, full, pictures_count } = attachment

  return (
    <div ref={root} className="attachment" onMouseDown={(e) => e.preventDefault()}>
      <PictureInput file={file} chosen={chosen} filmed={attachment.filmed} />
      <Button
        kind="icon"
        className="chat__add"
        aria-pressed={attached}
        aria-expanded={!!panel}
        aria-label={attached ? `Inspect attachment: ${label}` : 'Add attachment'}
        aria-busy={preparing}
        disabled={blocked || preparing}
        aria-haspopup={attached ? 'dialog' : 'menu'}
        onClick={toggle}
      >
        {picture && pictures_count === 0 ? (
          <img alt="" src={picture} />
        ) : pictures_count > 0 ? (
          <Paperclip weight="regular" />
        ) : attached ? (
          <Selection weight="regular" />
        ) : (
          <Paperclip weight="regular" />
        )}
      </Button>
      <Presence show={panel === 'menu'}>
        <Choices
          canvas={role === 'draw'}
          count={count}
          label={label}
          select={select}
          error={error}
          crop={() => show('crop')}
          picture={pick}
        />
      </Presence>
      <Presence show={panel === 'inspect'}>
        <Inspect
          picture={picture}
          label={label}
          error={error}
          more={
            pictures_count > 0 && {
              full,
              several: pictures_count > 1,
              crop: role === 'draw' && (() => show('crop')),
              pick,
            }
          }
          remove={() => {
            composer.attach({})
            finish()
          }}
        />
      </Presence>
      {panel === 'crop' && editor && (
        <CropDialog
          editor={editor}
          session={session}
          finish={(crop) => (crop ? add(crop) : finish())}
        />
      )}
    </div>
  )
}

type PictureInputProps = {
  file: React.RefObject<HTMLInputElement>
  chosen: (picked: readonly File[]) => Promise<void>
  filmed: (picked: File) => void
}

// The device's own library offers its pictures and its videos side by side, several at once:
// the pictures go with one video, as a message carries them.
function PictureInput({ file, chosen, filmed }: PictureInputProps) {
  return (
    <input
      ref={file}
      type="file"
      accept="image/*,video/*"
      multiple
      className="attachment__file"
      tabIndex={-1}
      aria-label="Picture or video to attach"
      onChange={(e) => {
        const pictures = pictures_among(e.target.files)
        const video = video_among(e.target.files)
        e.target.value = ''

        if (video !== null) filmed(video)

        void chosen(pictures)
      }}
    />
  )
}

type InspectProps = {
  picture: string | undefined
  label: string
  error: string
  remove: () => void

  // With pictures attached, the ways to add one more, or that the message is full.
  more: false | { full: boolean; several: boolean; crop: false | (() => void); pick: () => void }
}

function Inspect(props: InspectProps) {
  const { more, error } = props
  return (
    <div className="attachment__inspect" role="dialog" aria-label="Attachment">
      {props.picture && <img src={props.picture} alt="Attachment preview" />}
      <span>{props.label}</span>
      {more && !more.full && more.crop && (
        <Button kind="row" onClick={more.crop}>
          <Crop weight="regular" /> Crop another area
        </Button>
      )}
      {more && !more.full && (
        <Button kind="row" onClick={more.pick}>
          <Image weight="regular" /> Add another picture
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
      {!error && more && more.full && <span>{pictures_full}</span>}
      <Button kind="row" aria-label="Remove attachment" onClick={props.remove}>
        {icon_delete} {more && more.several ? 'Remove all' : 'Remove'}
      </Button>
    </div>
  )
}

function use_popover(
  open: boolean,
  root: React.RefObject<HTMLDivElement>,
  ticket: React.MutableRefObject<number>,
  close: () => void,
  finish: () => void,
) {
  useEffect(() => {
    if (!open) return

    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return

      e.preventDefault()
      e.stopPropagation()
      finish()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
      ticket.current++
    }
  }, [open])
}

type ChoicesProps = {
  canvas: boolean
  count: number
  label: string
  error: string
  select: () => void
  crop: () => void
  picture: () => void
}

function Choices({ canvas, count, label, error, select, crop, picture }: ChoicesProps) {
  return (
    <div className="attachment__menu" role="menu" aria-label="Attach">
      {canvas && (
        <Button kind="row" role="menuitem" disabled={!count} onClick={select}>
          <span className="attachment__tile">
            <Selection weight="regular" />
          </span>
          <span className="attachment__what">
            {count ? label : 'Select shapes'}
            <small>Editable, as drawn</small>
          </span>
        </Button>
      )}
      {canvas && (
        <Button kind="row" role="menuitem" onClick={crop}>
          <span className="attachment__tile">
            <Crop weight="regular" />
          </span>
          <span className="attachment__what">
            Crop an area<small>A picture of what you see</small>
          </span>
        </Button>
      )}
      <Button kind="row" role="menuitem" onClick={picture}>
        <span className="attachment__tile">
          <Image weight="regular" />
        </span>
        <span className="attachment__what">
          Add a picture<small>A screenshot, photo or video</small>
        </span>
      </Button>
      {error && <span role="alert">{error}</span>}
    </div>
  )
}

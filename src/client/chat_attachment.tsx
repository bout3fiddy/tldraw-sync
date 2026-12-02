import './chat_attachment.css'
import { AssertionError } from '../shared/assert'
import { useEffect, useRef, useState } from 'react'
import { useValue } from 'tldraw'
import { Paperclip } from '@phosphor-icons/react/dist/csr/Paperclip'
import { Crop } from '@phosphor-icons/react/dist/csr/Crop'
import { Selection } from '@phosphor-icons/react/dist/csr/Selection'
import { Image } from '@phosphor-icons/react/dist/csr/Image'
import { picture_among, picture_draft, PictureError } from './picture_attach'
import { CropDialog } from './crop_dialog'
import { selection_preview } from './crop_capture'
import { selection_capture } from './chat_delivery'
import { voice_length } from '../shared/chat_voice'
import { icon_delete, icon_microphone } from './icons'
import type { ChatProps } from './chat_pane'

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
  const { attached, picture, label, spoken } = attached_read(composer, count)
  const close = () => {
    ticket.current++
    show(null)
    fail('')
  }
  const finish = () => {
    close()
    requestAnimationFrame(() => {
      const target = editing.current
        ? root.current?.closest('.chat__composer')?.querySelector('textarea')
        : root.current?.querySelector('button')
      target?.focus({ preventScroll: true })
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

  const refuse = (message: string) => {
    fail(message)
    show('menu')
  }
  const picking = use_picture(props, ticket, { fail, finish, refuse })
  const toggle = () => {
    if (panel) return finish()

    editing.current = document.activeElement?.id === 'chat-field'

    // The Mac's screen only watches the canvas: a picture is all it has to attach.
    if (!attached && props.role !== 'draw') return picking.pick()

    show(attached ? 'inspect' : 'menu')
  }
  const state = { panel, root, show, finish, attached, label, toggle, picture, count, spoken }
  return { ...state, select, error, ...picking }
}

// What is attached, as the button shows and names it.
function attached_read(composer: ChatProps['composer'], count: number) {
  const { selection } = composer

  // While a message is being sent its picture is the request's, and still shown here.
  const crop = composer.crop ?? composer.pending?.crop
  const voice = composer.voice ?? composer.pending?.voice
  const shapes = selection?.ids.length ?? count
  const picture = crop ? `data:image/png;base64,${crop.png}` : composer.preview
  const label = crop
    ? `Picture · ${crop.width} × ${crop.height}`
    : voice
      ? `Voice message ${voice_length(voice.seconds)}`
      : `${shapes} selected ${shapes === 1 ? 'shape' : 'shapes'}`
  return { attached: !!selection || !!crop || !!voice, picture, label, spoken: !!voice }
}

// A picture from this device: a screenshot, a photo, a file. The system's own picker opens,
// and what it returns is fitted and attached; the menu opens to say why if it cannot be.
function use_picture(
  { composer, composer_props }: ChatProps,
  ticket: React.MutableRefObject<number>,
  panel: { fail: (text: string) => void; finish: () => void; refuse: (text: string) => void },
) {
  const file = useRef<HTMLInputElement>(null)
  const [preparing, prepare] = useState(false)
  const blocked =
    !composer.readable || composer.busy || !!composer.pending || !composer_props.linked
  const chosen = async (picked: File | null) => {
    if (picked === null || blocked || preparing) return

    const current = ++ticket.current
    prepare(true)
    panel.fail('')

    try {
      const draft = await picture_draft(picked, composer_props.session)

      if (ticket.current !== current) return

      composer.attach({ crop: draft })
      panel.finish()
    } catch (e) {
      if (!(e instanceof PictureError)) throw e

      if (ticket.current === current) panel.refuse(e.message)
    } finally {
      prepare(false)
    }
  }
  const pick = () => file.current?.click()
  return { file, pick, chosen, preparing, blocked }
}

export function ChatAttachment(props: ChatProps & { attachment: Attachment }) {
  const { composer, composer_props, role, attachment } = props
  const { editor, session } = composer_props
  const { root, panel, show, finish, attached, label, toggle, picture, count, select } = attachment
  const { error, file, pick, chosen, preparing, blocked } = attachment

  return (
    <div ref={root} className="attachment" onMouseDown={(e) => e.preventDefault()}>
      <PictureInput file={file} chosen={chosen} />
      <button
        type="button"
        className="chat__add"
        aria-pressed={attached}
        aria-expanded={!!panel}
        aria-label={attached ? `Inspect attachment: ${label}` : 'Add attachment'}
        aria-busy={preparing}
        disabled={blocked || preparing}
        aria-haspopup={attached ? 'dialog' : 'menu'}
        onClick={toggle}
      >
        {picture ? (
          <img alt="" src={picture} />
        ) : attachment.spoken ? (
          icon_microphone
        ) : attached ? (
          <Selection weight="light" />
        ) : (
          <Paperclip weight="light" />
        )}
      </button>
      {panel === 'menu' && (
        <Choices
          canvas={role === 'draw'}
          count={count}
          label={label}
          select={select}
          error={error}
          crop={() => show('crop')}
          picture={pick}
        />
      )}
      {panel === 'inspect' && (
        <Inspect
          picture={picture}
          label={label}
          remove={() => {
            composer.attach({})
            finish()
          }}
        />
      )}
      {panel === 'crop' && editor && (
        <CropDialog
          editor={editor}
          session={session}
          finish={(crop) => {
            if (crop) composer.attach({ crop })

            finish()
          }}
        />
      )}
    </div>
  )
}

type PictureInputProps = {
  file: React.RefObject<HTMLInputElement>
  chosen: (picked: File | null) => Promise<void>
}

function PictureInput({ file, chosen }: PictureInputProps) {
  return (
    <input
      ref={file}
      type="file"
      accept="image/*"
      className="attachment__file"
      tabIndex={-1}
      aria-label="Picture to attach"
      onChange={(e) => {
        const picked = picture_among(e.target.files)
        e.target.value = ''
        void chosen(picked)
      }}
    />
  )
}

function Inspect(props: { picture: string | undefined; label: string; remove: () => void }) {
  return (
    <div className="attachment__inspect" role="dialog" aria-label="Attachment">
      {props.picture && <img src={props.picture} alt="Attachment preview" />}
      <span>{props.label}</span>
      <button aria-label="Remove attachment" onClick={props.remove}>
        {icon_delete} Remove
      </button>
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
        <button role="menuitem" disabled={!count} onClick={select}>
          <Selection weight="light" />
          <span>
            {count ? label : 'Select shapes'}
            <small>Editable, as drawn</small>
          </span>
        </button>
      )}
      {canvas && (
        <button role="menuitem" onClick={crop}>
          <Crop weight="light" />
          <span>
            Crop an area<small>A picture of what you see</small>
          </span>
        </button>
      )}
      <button role="menuitem" onClick={picture}>
        <Image weight="light" />
        <span>
          Add a picture<small>A screenshot or photo</small>
        </span>
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  )
}

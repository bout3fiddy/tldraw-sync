import './chat_attachment.css'
import { AssertionError } from '../shared/assert'
import { useEffect, useRef, useState } from 'react'
import { useValue } from 'tldraw'
import { Paperclip } from '@phosphor-icons/react/dist/csr/Paperclip'
import { Crop } from '@phosphor-icons/react/dist/csr/Crop'
import { Selection } from '@phosphor-icons/react/dist/csr/Selection'
import { CropDialog } from './crop_dialog'
import { selection_preview } from './crop_capture'
import { selection_capture } from './chat_delivery'
import { icon_delete } from './icons'
import type { ChatProps } from './chat_pane'

function use_attachment({ composer, composer_props }: ChatProps) {
  const { editor, session } = composer_props
  const [panel, show] = useState<'menu' | 'inspect' | 'crop' | null>(null)
  const [error, fail] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const ticket = useRef(0)
  const editing = useRef(false)
  const count = useValue('attachable shapes', () => editor?.getSelectedShapeIds().length ?? 0, [
    editor,
  ])
  const { selection, crop } = composer
  const attached = !!selection || !!crop
  const picture = crop ? `data:image/png;base64,${crop.png}` : composer.preview
  const label = crop
    ? `Picture of the canvas · ${crop.width} × ${crop.height}`
    : `${selection?.ids.length ?? count} selected ${
        (selection?.ids.length ?? count) === 1 ? 'shape' : 'shapes'
      }`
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

  const toggle = () => {
    if (panel) return finish()

    editing.current = document.activeElement?.id === 'chat-field'
    show(attached ? 'inspect' : 'menu')
  }
  return { panel, root, show, finish, attached, label, toggle, picture, count, select, error }
}

export function ChatAttachment(props: ChatProps) {
  const { composer, composer_props, role } = props
  const { editor, session } = composer_props
  const { root, panel, show, finish, attached, label, toggle, picture, count, select, error } =
    use_attachment(props)

  if (role !== 'draw' && !attached) return null

  return (
    <div ref={root} className="attachment" onMouseDown={(e) => e.preventDefault()}>
      <button
        type="button"
        className="chat__add"
        aria-pressed={attached}
        aria-expanded={!!panel}
        aria-label={attached ? `Inspect attachment: ${label}` : 'Add attachment'}
        disabled={
          !composer.readable || composer.busy || !!composer.pending || !composer_props.linked
        }
        aria-haspopup={attached ? 'dialog' : 'menu'}
        onClick={toggle}
      >
        {picture ? (
          <img alt="" src={picture} />
        ) : attached ? (
          <Selection weight="light" />
        ) : (
          <Paperclip weight="light" />
        )}
      </button>
      {panel === 'menu' && (
        <Choices
          count={count}
          label={label}
          select={select}
          error={error}
          crop={() => show('crop')}
        />
      )}
      {panel === 'inspect' && (
        <div className="attachment__inspect" role="dialog" aria-label="Attachment">
          {picture && <img src={picture} alt="Attachment preview" />}
          <span>{label}</span>
          <button
            aria-label="Remove attachment"
            onClick={() => {
              composer.attach({})
              finish()
            }}
          >
            {icon_delete} Remove
          </button>
        </div>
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
  count: number
  label: string
  error: string
  select: () => void
  crop: () => void
}

function Choices({ count, label, error, select, crop }: ChoicesProps) {
  return (
    <div className="attachment__menu" role="menu" aria-label="Attach">
      <button role="menuitem" disabled={!count} onClick={select}>
        <Selection weight="light" />
        <span>
          {count ? label : 'Select shapes'}
          <small>Editable, as drawn</small>
        </span>
      </button>
      <button role="menuitem" onClick={crop}>
        <Crop weight="light" />
        <span>
          Crop an area<small>A picture of what you see</small>
        </span>
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  )
}

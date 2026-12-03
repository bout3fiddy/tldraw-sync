// A place to paste a picture onto the canvas by touch. An iPad offers Paste only in a field,
// and a page loaded over plain HTTP, as the iPad's is, cannot read the clipboard itself. So
// the board's menu opens this small field: press and hold, Paste, and the picture goes the way
// a chosen one does. Nothing typed is kept; only a pasted picture is taken.

import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent } from 'react'
import { icon_close_small } from './icons'
import { picture_among } from './picture_attach'

type Props = { onPicture: (file: File) => void; onNothing: () => void; onClose: () => void }

export function PasteBox({ onPicture, onNothing, onClose }: Props) {
  const field = useRef<HTMLDivElement>(null)
  useEffect(() => field.current?.focus(), [])

  const paste = (event: ClipboardEvent) => {
    const picture = picture_among(event.clipboardData.files)
    event.preventDefault()
    event.stopPropagation()

    if (picture === null) return onNothing()

    onPicture(picture)
    onClose()
  }
  const key_down = (event: KeyboardEvent) => {
    if (event.key === 'Escape') onClose()
  }
  return (
    <aside className="paste" aria-label="Paste picture" onKeyDown={key_down}>
      <div
        ref={field}
        className="paste__field"
        role="textbox"
        aria-label="Press and hold here, then Paste"
        contentEditable
        suppressContentEditableWarning
        inputMode="none"
        tabIndex={0}
        onPaste={paste}
        onBeforeInput={(event) => event.preventDefault()}
        onDrop={(event) => event.preventDefault()}
      />
      <button type="button" className="paste__close" aria-label="Close" onClick={onClose}>
        {icon_close_small}
      </button>
    </aside>
  )
}

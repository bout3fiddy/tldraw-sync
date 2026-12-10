// A box of plain words that is not a form control. Chrome on the iPhone lays its bar of
// passwords, cards and addresses over the keyboard for every input and textarea, whatever
// autocomplete says; an element that is only editable as plain text it leaves alone.
// The caller holds the words, as it would a controlled field's: the box shows them, and each
// edit is offered back to be kept, or refused and undone.

import { useEffect, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent } from 'react'
import { keyboard_drawn } from './screen_keyboard'

// The words a box shows. The browser ends a box's text with a line break of its own when the
// last line is empty, so the caret has a line to stand on: that one is not a word. A line the
// browser begins as a block of its own, as it does for a line break inserted with the words,
// is a line break too. The function carries all it needs, so a test can run it in the page.
export function plain_text_read(element: Pick<Node, 'childNodes'>): string {
  let words = ''
  const walk = (node: Pick<Node, 'childNodes'>) => {
    for (const child of node.childNodes) {
      if (child.nodeName === '#text') {
        words += child.nodeValue ?? ''
      } else if (child.nodeName === 'BR') {
        words += '\n'
      } else {
        const block = child.nodeName === 'DIV' || child.nodeName === 'P'

        if (block && words !== '' && !words.endsWith('\n')) words += '\n'

        walk(child)
      }
    }
  }
  walk(element)
  return words.endsWith('\n') ? words.slice(0, -1) : words
}

// Words that end in a line break take one more, so the empty last line is drawn. The caret is
// put after the words, as a field's is when its value is set, if the box has the focus.
function plain_text_write(element: HTMLElement, words: string): void {
  element.textContent = words.endsWith('\n') ? `${words}\n` : words

  if (document.activeElement !== element) return

  caret_end(element, words.length)
}

function caret_end(element: HTMLElement, offset: number): void {
  const range = document.createRange()
  const text = element.firstChild

  if (text?.nodeType === Node.TEXT_NODE) {
    range.setStart(text, Math.min(offset, text.nodeValue?.length ?? 0))
  } else {
    range.selectNodeContents(element)
    range.collapse(false)
  }

  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

// Focused by the page, the box keeps the caret where it was; with none in it, the caret goes
// after the words. A browser would put it before them.
export function plain_text_focus(element: HTMLElement): void {
  element.focus({ preventScroll: true })
  const selection = window.getSelection()

  if (selection !== null && selection.rangeCount > 0) {
    if (element.contains(selection.getRangeAt(0).startContainer)) return
  }

  caret_end(element, plain_text_read(element).length)
}

// Shift or Option and Return is a new line, and so is Return on a keyboard drawn on the screen,
// as a phone's: there a message goes by Send, as in any app for messages. The box breaks the
// line only when asked to: left to itself, Option and Return begins a block and draws no new
// line.
export function plain_text_line_break(event: KeyboardEvent, held: boolean): boolean {
  const breaks = event.shiftKey || event.altKey || keyboard_drawn()

  if (event.key !== 'Enter' || !breaks) return false

  event.preventDefault()

  if (!held) document.execCommand('insertLineBreak')

  return true
}

// `held`: the words are kept as they are and the box keeps the focus and the keyboard, as a
// read-only field does. A composition cannot be refused; what it leaves is undone.
export function use_plain_text(words: string, change: (words: string) => void, held: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const shown = useRef(words)
  const composing = useRef(false)
  const sync = () => {
    const element = ref.current

    if (element === null || composing.current) return

    if (plain_text_read(element) !== shown.current) plain_text_write(element, shown.current)
  }
  useLayoutEffect(() => {
    shown.current = words
    sync()
  }, [words])
  useEffect(() => {
    const element = ref.current

    if (element === null || !held) return

    const refuse = (event: InputEvent) => event.preventDefault()
    element.addEventListener('beforeinput', refuse)
    return () => element.removeEventListener('beforeinput', refuse)
  }, [held])
  // The edit is offered; once the words kept are rendered, the box shows them, so an edit
  // refused is undone, as it is in a controlled field.
  const offer = (event: FormEvent<HTMLDivElement>) => {
    change(plain_text_read(event.currentTarget))
    queueMicrotask(sync)
  }
  const events = {
    onInput: offer,
    onCompositionStart: () => (composing.current = true),
    onCompositionEnd: (event: FormEvent<HTMLDivElement>) => {
      composing.current = false
      offer(event)
    },
  }
  return { ref, ...events }
}

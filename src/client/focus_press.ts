// Whether the last thing a person did was press the page with a finger, the Pencil or a mouse.
// They see where they are touching, and to them a focus ring is a stray border, so `styles.css`
// shows none. Tab brings it back, and so does an arrow key outside a text field, where it moves
// between choices. Until the first press the browser decides: a switch control or a screen
// reader may move the focus with no key and no press.

const keys_move = new Set(['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp'])

export function focus_press_install(page: Document): void {
  const root = page.documentElement
  page.addEventListener('pointerdown', () => (root.dataset.pressed = ''), { capture: true })
  page.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Tab' || (keys_move.has(event.key) && !typing_in(event.target))) {
        delete root.dataset.pressed
      }
    },
    { capture: true },
  )
}

function typing_in(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea, select'))
  )
}

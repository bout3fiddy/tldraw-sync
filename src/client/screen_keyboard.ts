// The keyboard a phone or an iPad draws on its screen. It covers the foot of the page without
// changing the page's size: the part of the page in sight grows shorter, and the browser may
// move that part up the page to keep the field being written in above the keyboard. A
// keyboard of the device's own leaves at most a bar of shortcuts over the foot.

// The least a keyboard drawn on the screen takes from the part in sight: less is a bar of
// shortcuts, or a browser's bars coming and going.
const drawn_keyboard_px_min = 150

// How much of the foot of the window a keyboard covers now, below the part in sight, in CSS
// pixels: what the chat lifts its field by.
export function keyboard_covered_px(): number {
  const viewport = window.visualViewport

  if (!viewport) return 0

  return Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height)
}

// The tallest the part in sight has been at its width, in the page's own pixels: the page with
// no keyboard over it. A turn of the device begins it again.
let open = { width: 0, height: 0 }

function viewport_seen(viewport: VisualViewport): void {
  const width = Math.round(viewport.width * viewport.scale)
  const height = viewport.height * viewport.scale

  if (width !== open.width || height > open.height) open = { width, height }
}

if (typeof window !== 'undefined' && window.visualViewport) {
  const viewport = window.visualViewport
  viewport_seen(viewport)
  viewport.addEventListener('resize', () => viewport_seen(viewport))
}

// Whether the keys come from a keyboard drawn on the screen, as a phone's: on a touch screen,
// the part in sight is shorter than it is with no keyboard, by a keyboard's height. On 2026-12-10
// the iPhone moved the part in sight up the page for the field, so what lay below it was
// nothing, and its Return still sent: the part's height says it wherever it stands.
export function keyboard_drawn(): boolean {
  const viewport = window.visualViewport

  if (!viewport || !matchMedia('(any-pointer: coarse)').matches) return false

  viewport_seen(viewport)
  return open.height - viewport.height * viewport.scale >= drawn_keyboard_px_min
}

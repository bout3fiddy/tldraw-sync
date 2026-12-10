// The keyboard a phone or an iPad draws on its screen. It covers the foot of the page without
// changing the page's size: what it hides is the window less the part of the page in sight. A
// keyboard of the device's own leaves at most a bar of shortcuts there.

// The least a keyboard drawn on the screen covers: less is a bar of shortcuts, or nothing.
const drawn_keyboard_px_min = 150

// How much of the foot of the page a keyboard covers now, in CSS pixels.
export function keyboard_covered_px(): number {
  const viewport = window.visualViewport

  if (!viewport) return 0

  return Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height)
}

// Whether the keys come from a keyboard drawn on the screen, as a phone's.
export const keyboard_drawn = (): boolean => keyboard_covered_px() >= drawn_keyboard_px_min

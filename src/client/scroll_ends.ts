// A scroller that fades at whichever end holds more than it shows, so what is out of sight is
// known to be there and nothing is cut off hard at its edge: the tray of work, up and down, or
// a row, sideways. The fade itself is the .scroll-ends rule in styles.css; this says which ends
// hold more. They are measured as it scrolls, as it is resized, as what it holds is resized,
// and as what it holds ends a motion: a row that rises into place reaches past the rim until
// it lands, and no resize says when it has. `key` names when what it holds may be other
// elements, to watch those instead.

import { useCallback, useEffect, useRef, useState } from 'react'
import { assert } from '../shared/assert'

export type ScrollAxis = 'x' | 'y'

export function use_scroll_ends<T extends HTMLElement>(axis: ScrollAxis, key: unknown) {
  const ref = useRef<T>(null)
  const [ends, ends_set] = useState({ before: false, after: false })
  const measure = useCallback(() => {
    const scroller = ref.current

    if (scroller === null) return

    const [at, shown, whole] =
      axis === 'x'
        ? [scroller.scrollLeft, scroller.clientWidth, scroller.scrollWidth]
        : [scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight]
    assert(whole >= shown, 'a scroller holds at least what it shows')
    const before = at > 1
    const after = at + shown < whole - 1
    ends_set((was) => (was.before === before && was.after === after ? was : { before, after }))
  }, [axis])
  useEffect(() => {
    const scroller = ref.current

    if (scroller === null) return

    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(scroller)

    for (const held of scroller.children) watch.observe(held)

    scroller.addEventListener('animationend', measure)
    scroller.addEventListener('transitionend', measure)
    return () => {
      watch.disconnect()
      scroller.removeEventListener('animationend', measure)
      scroller.removeEventListener('transitionend', measure)
    }
  }, [measure, key])
  return {
    ref,
    measure,
    props: {
      ref,
      onScroll: measure,
      'data-before': ends.before,
      'data-after': ends.after,
    },
  }
}

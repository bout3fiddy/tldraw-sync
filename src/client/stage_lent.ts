// A stage an agent opened to take a picture is the agent's, not the person's: nobody asked to
// see it, and left open it holds its board open on the Mac for good, one tab for each board an
// agent ever looked at. The command that opens one marks its address (`shared/board_render.ts`),
// and a stage so marked closes itself once no picture has been asked of it for a while. A
// stage the person opened carries no mark and stays, and so does a marked one the person has
// since touched or typed in: it is theirs from then on.
//
// A browser lets a page close its own tab only while the tab has shown nothing else, which is
// so for a tab opened on this address. Where a browser refuses, the tab stays, as before.

import { assert } from '../shared/assert'
import { stage_lent_idle_ms, stage_lent_mark } from '../shared/board_render'

let used: (() => void) | null = null

// A picture was asked of this page: a stage on loan is kept a while longer.
export function stage_lent_used(): void {
  used?.()
}

export function stage_lent_install(): void {
  const query = new URLSearchParams(location.search)

  if (query.get(stage_lent_mark.name) !== stage_lent_mark.value) return

  // The mark goes from the address: reloaded or copied by the person, the page is theirs.
  query.delete(stage_lent_mark.name)
  const search = query.toString()
  history.replaceState(history.state, '', location.pathname + (search === '' ? '' : `?${search}`))

  let timer: ReturnType<typeof setTimeout> | null = null
  const wait = () => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => window.close(), stage_lent_idle_ms)
  }
  const kept = (event: Event) => {
    if (!event.isTrusted || timer === null) return

    clearTimeout(timer)
    timer = null
    used = null
  }
  assert(used === null, 'a page is lent once')
  used = wait
  wait()
  window.addEventListener('pointerdown', kept, true)
  window.addEventListener('keydown', kept, true)
}

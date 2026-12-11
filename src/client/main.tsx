// One build, two pages. The address decides the role and the board: the QR code leads to a
// board's draw page, and the Mac opens its stage. `/` and `/draw` are role-specific homes.

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'tldraw/tldraw.css'
import { assert } from '../shared/assert'
import { board_page_parse } from '../shared/board_session'
import { App } from './app'
import { generation_valid } from '../shared/generation'
import { page_generation } from './page_generation'
import { focus_press_install } from './focus_press'
import { Notice } from './notice'
import { hidden_frames_install } from './hidden_frames'
import { stage_lent_install } from './stage_lent'
import { device_pair } from './chat_delivery'
import { licence_ping_install } from './licence_ping'
import { roads_install } from './roads'
import './styles.css'

// Before tldraw's licence check can report this page's address with its pairing code in it.
licence_ping_install(window)

// A page opened from the handshake server talks straight to the computer when it is at home with
// it.
roads_install()

const root = document.getElementById('root')
assert(root !== null, 'the page has a root element')

const page = board_page_parse(window.location.pathname) ?? {
  id: null,
  role: 'stage' as const,
}

// Older daemons without either signal cannot safely host this client.
const native =
  page_generation === undefined
    ? document.documentElement.dataset.boardNative === 'true'
    : generation_valid(page_generation)

if (native) {
  pairing_retired()
  device_paired()
  window.addEventListener('hashchange', pairing_retired)
  window.addEventListener('hashchange', device_paired)
}

// An address from the stage's QR or `tldraw-sync pair` carries a code: it paired this device
// with the Mac as the page opened (http_gate.ts). The code stays in the address while this page
// is open: an icon saved to the home screen from here keeps its own storage and cookies, apart
// from the browser's, and pairs itself with the same code when it first opens. It is kept in the
// query, not after the #, which the person's saved icons lost. A code refused goes. Nothing is
// said on screen either way: the person pairs once and asked not to be told (2026-12-10).
function device_paired(): void {
  const query = new URLSearchParams(location.search)
  const found = [query.get('device'), /^#device=(.*)$/.exec(location.hash)?.[1]]
  const code = found.find((one): one is string => one != null && /^[0-9a-f]{32}$/.test(one))

  if (code === undefined) return

  const address = (kept: string | null) => {
    if (kept === null) query.delete('device')
    else query.set('device', kept)
    const search = query.toString()
    history.replaceState(history.state, '', location.pathname + (search === '' ? '' : `?${search}`))
  }
  address(code)

  // Opened by its code, the page has a cookie already: the board tells it the token that goes
  // with it, which replaces any an earlier pairing left here.
  const heard = (outcome: 'paired' | 'kept' | 'refused') => {
    if (outcome === 'kept') return
    if (outcome === 'refused') address(null)
    document.documentElement.setAttribute('data-device', outcome)
  }
  void device_pair(code).then(heard, () => heard('refused'))
}

document.documentElement.dataset.role = page.role
focus_press_install(document)

// Only the stage: the iPad is in hand whenever it draws, and its pen path stays untouched.

if (native && page.role === 'stage') hidden_frames_install()

// After the frames: a stage on loan counts its idle time while hidden too.
if (native && page.role === 'stage') stage_lent_install()

// Earlier QR codes put a pairing credential in the address, and earlier pages kept one in this
// browser. Neither grants anything now: the link alone opens the board and its chat. Both are
// taken away before the page renders, so neither lingers in history or storage.
function pairing_retired(): void {
  if (/(^|[#&])(enroll|pair)=/.test(location.hash)) {
    history.replaceState(history.state, '', location.pathname + location.search)
  }

  try {
    for (const store of [localStorage, sessionStorage]) {

      // Backwards, so a removal does not skip its neighbour. Bounded by the store's length.
      for (let i = store.length - 1; i >= 0; i--) {
        const name = store.key(i)

        if (name?.startsWith('board.pair.')) store.removeItem(name)
      }
    }
  } catch {
    // Restricted storage holds nothing this page could have written.
  }

  assert(!/(^|[#&])enroll=/.test(location.hash), 'no enrollment code stays in the address')
}

createRoot(root).render(
  <StrictMode>
    {native ? (
      <App role={page.role} initial={page.id} />
    ) : (
      <Notice text="Unsupported board. Open a board on a tldraw-sync computer." />
    )}
  </StrictMode>,
)

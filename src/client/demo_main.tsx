// The page of a board kept as a file (`demo_page.tsx`): `demo.html?board=<name>` opens the one
// in `boards/<name>/` beside the page. It needs no Mac, and speaks to none.

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'tldraw/tldraw.css'
import { assert } from '../shared/assert'
import { demo_name_valid } from './demo_board'
import { DemoPage } from './demo_page'
import { focus_press_install } from './focus_press'
import { Notice } from './notice'
import './styles.css'

const root = document.getElementById('root')
assert(root !== null, 'the page has a root element')
const name = new URLSearchParams(window.location.search).get('board') ?? ''
document.documentElement.dataset.role = 'draw'
focus_press_install(document)

createRoot(root).render(
  <StrictMode>
    {demo_name_valid(name) ? <DemoPage name={name} /> : <Notice text="There is no such board." />}
  </StrictMode>,
)

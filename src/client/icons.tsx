// The interface's icons. The rail and chat use Phosphor at its regular weight, beside drawn
// icons of a 1.75 stroke with round ends. Each is imported on its own to keep the
// bundle small.
// tldraw's icon font is not loaded, because its interface is hidden.

import type { Icon } from '@phosphor-icons/react'
import { ArrowClockwise } from '@phosphor-icons/react/dist/csr/ArrowClockwise'
import { Asterisk } from '@phosphor-icons/react/dist/csr/Asterisk'
import { ArrowDown } from '@phosphor-icons/react/dist/csr/ArrowDown'
import { ArrowUp } from '@phosphor-icons/react/dist/csr/ArrowUp'
import { CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown'
import { Check } from '@phosphor-icons/react/dist/csr/Check'
import { Stack } from '@phosphor-icons/react/dist/csr/Stack'
import { TextAlignLeft } from '@phosphor-icons/react/dist/csr/TextAlignLeft'
import { CaretLeft } from '@phosphor-icons/react/dist/csr/CaretLeft'
import { CaretRight } from '@phosphor-icons/react/dist/csr/CaretRight'
import { Copy } from '@phosphor-icons/react/dist/csr/Copy'
import { Desktop } from '@phosphor-icons/react/dist/csr/Desktop'
import { DeviceMobile } from '@phosphor-icons/react/dist/csr/DeviceMobile'
import { DeviceTablet } from '@phosphor-icons/react/dist/csr/DeviceTablet'
import { FolderPlus } from '@phosphor-icons/react/dist/csr/FolderPlus'
import { Files } from '@phosphor-icons/react/dist/csr/Files'
import { FrameCorners } from '@phosphor-icons/react/dist/csr/FrameCorners'
import { House } from '@phosphor-icons/react/dist/csr/House'
import { PencilSimpleLine } from '@phosphor-icons/react/dist/csr/PencilSimpleLine'
import { Microphone } from '@phosphor-icons/react/dist/csr/Microphone'
import { Pause } from '@phosphor-icons/react/dist/csr/Pause'
import { Play } from '@phosphor-icons/react/dist/csr/Play'
import { Plus } from '@phosphor-icons/react/dist/csr/Plus'
import { Stop } from '@phosphor-icons/react/dist/csr/Stop'
import { PushPin } from '@phosphor-icons/react/dist/csr/PushPin'
import { QrCode } from '@phosphor-icons/react/dist/csr/QrCode'
import { LockSimple } from '@phosphor-icons/react/dist/csr/LockSimple'
import { Users } from '@phosphor-icons/react/dist/csr/Users'
import { EyeSlash } from '@phosphor-icons/react/dist/csr/EyeSlash'
import { SlidersHorizontal } from '@phosphor-icons/react/dist/csr/SlidersHorizontal'
import { Trash } from '@phosphor-icons/react/dist/csr/Trash'
import { X } from '@phosphor-icons/react/dist/csr/X'
import { WifiSlash } from '@phosphor-icons/react/dist/csr/WifiSlash'
import type { ReactNode } from 'react'

const icon_size_px = 24

function glyph(Glyph: Icon, size_px = icon_size_px): ReactNode {
  return <Glyph size={size_px} weight="regular" aria-hidden="true" focusable="false" />
}

// The board's own instruments are drawn as the One canvas design draws them: plain strokes at
// one and a half units, in whatever ink the control is set in.
function drawn(paths: readonly string[], size_px = icon_size_px, width = 1.75): ReactNode {
  return (
    <svg
      width={size_px}
      height={size_px}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}

const pen_path = 'M15.5 4.5l4 4L9 19l-5 1 1-5z'
const chat_path = 'M4 5.5h16v10.5H10l-4.5 3.5V16H4z'

export const icon_pen = drawn([pen_path])
export const icon_eraser = drawn([
  'M14 4.5l5.5 5.5-8.5 8.5H6.5L4.5 16.5z',
  'M9 9.5l5.5 5.5M11 18.5h8.5',
])
// Ephemeral comment lasso: an evenly dashed ring, no dot.
export const icon_lasso = (
  <svg
    width={icon_size_px}
    height={icon_size_px}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="12" cy="12" r="7.25" strokeDasharray="2.6 3.91" />
  </svg>
)
export const icon_undo = drawn(['M9 6L4.5 10.5 9 15', 'M5 10.5h9a5 5 0 010 10h-3'])
export const icon_redo = drawn(['M15 6l4.5 4.5L15 15', 'M19 10.5h-9a5 5 0 000 10h3'])

// The whole drawing brought into view: the screen's four corners about a stroke.
export const icon_fit = drawn([
  'M4.5 9V6.5a2 2 0 012-2H9',
  'M15 4.5h2.5a2 2 0 012 2V9',
  'M19.5 15v2.5a2 2 0 01-2 2H15',
  'M9 19.5H6.5a2 2 0 01-2-2V15',
  'M8.5 14C11 8.5 13 15.5 15.5 10',
])

// A picture pasted in: a clipboard holding one, a hill and a sun.
export const icon_paste = drawn([
  'M9 5H7a2 2 0 00-2 2v11.5a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2',
  'M10 3.5h4a1 1 0 011 1v1a1 1 0 01-1 1h-4a1 1 0 01-1-1v-1a1 1 0 011-1z',
  'M8 17l3-3.5 2.5 2.5 1-1 1.5 2',
  'M14.5 11h.01',
])
export const icon_chat = drawn([chat_path], 22)

// On a phone, the chat pulled up: the same button takes it back down to the drawing.
export const icon_chat_down = drawn(['M6 9.5l6 6 6-6'], 20, 1.9)

// The view switch: the chosen answer's tick and the step controls.
export const icon_check_small = drawn(['M5 12.5l4.5 4.5L19 7.5'], 20, 2)

// An update: the newer version, up.
export const icon_update = drawn(['M12 19V5', 'M6 11l6-6 6 6'], 20, 1.8)

// Start: on its way, to the right. The model chosen: a tick in its disc.
export const icon_go = drawn(['M4.5 12h15', 'M13.5 6l6 6-6 6'], 18, 2)
export const icon_tick = drawn(['M5 12.5l4.5 4.5L19 7.5'], 14, 2.75)
export const icon_step_back = drawn(['M14.5 6L8.5 12l6 6'], 20, 1.75)
export const icon_step_next = drawn(['M9.5 6l6 6-6 6'], 20, 1.75)
export const icon_boards = (
  <svg
    width={icon_size_px}
    height={icon_size_px}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    aria-hidden="true"
    focusable="false"
  >
    <rect x="3.5" y="4.5" width="17" height="15" rx="1" />
    <path d="M9 4.5v15" />
  </svg>
)
export const icon_plus = glyph(Plus, 20)
// The board's pages, one on top of another.
export const icon_pages = glyph(Files)
export const icon_plus_page = glyph(Plus, 28)
export const icon_agent = glyph(Asterisk, 20)
export const icon_microphone = glyph(Microphone, 20)
export const icon_run = glyph(Play, 18)
export const icon_stop = <Stop size={18} weight="fill" aria-hidden="true" focusable="false" />

// The mark on a video's tile, over a frame of it or alone.
export const icon_film = <Play size={12} weight="fill" aria-hidden="true" focusable="false" />
export const icon_pause = glyph(Pause, 18)
export const icon_fold = glyph(CaretDown, 14)
export const icon_done = glyph(Check, 14)
export const icon_copy = glyph(Copy, 20)
export const icon_copied = glyph(Check, 20)
export const icon_close_small = glyph(X, 20)
export const icon_pin = glyph(PushPin)
export const icon_delete = glyph(Trash, 20)
export const icon_rename = glyph(PencilSimpleLine, 20)
export const icon_rename_small = glyph(PencilSimpleLine, 16)
export const icon_pair = glyph(QrCode)
export const icon_lock = glyph(LockSimple, 14)
export const icon_people = glyph(Users, 16)
export const icon_unseen = glyph(EyeSlash, 14)
export const icon_offline = glyph(WifiSlash, 20)
export const icon_recenter = glyph(FrameCorners)
export const icon_project_new = glyph(FolderPlus)

// Home and Settings, in the list of boards and on their own pages; a row that opens its
// choices; and the kinds of device paired with this Mac.
export const icon_home = glyph(House, 20)
export const icon_settings = glyph(SlidersHorizontal, 20)
export const icon_prompt = glyph(TextAlignLeft, 20)
export const icon_packs = glyph(Stack, 20)
export const icon_back = glyph(CaretLeft, 20)
export const icon_row_opens = glyph(CaretRight, 14)
export const icon_phone = glyph(DeviceMobile, 22)
export const icon_tablet = glyph(DeviceTablet, 22)
export const icon_computer = glyph(Desktop, 22)

// The chat's: adding the sketch, a sent sketch's place, sending again, opening the canvas.
export const icon_retry = glyph(ArrowClockwise, 20)
export const icon_newest = glyph(ArrowDown, 20)

// The send arrow keeps one small size whatever the message grows to. It is set on solid ink,
// where a light stroke would thin out, so it alone is drawn bold.
export const icon_send = <ArrowUp size={18} weight="bold" aria-hidden="true" focusable="false" />

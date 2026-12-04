// The place beside the board's name, at the top left over the canvas, for a control of the
// drawing on show. The shell draws the name and owns the place; a drawing fills it.

import { createContext } from 'react'

export const TitleSlotContext = createContext<HTMLElement | null>(null)

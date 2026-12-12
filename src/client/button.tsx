// The one button. Its kind says what it is, and buttons.css alone says how each kind looks:
//
//   main      the one to take on a sheet: a green word, underlined
//   firm      the one deed a screen waits on, such as letting a guest in: a word on green,
//             its corners turned a little
//   action    anything else to do: a green word
//   quiet     leave, go elsewhere, fold: a grey word
//   danger    what cannot be undone: a rose word
//   pill      a word that never changes, on green; pill-quiet, on the blotter
//   icon      44 round; disc, on a 40 stone; close, a grey cross; send, the green disc
//   stop      the white stone that ends what an agent does; stop-edged, its mark on a line
//   row       a line of a list or a menu, 48 tall
//
// A name or a count is a word, never a pill: it grows. buttons.test.ts holds every button to it.

import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes } from 'react'
import { icon_close_small } from './icons'

export type ButtonKind =
  | 'main'
  | 'firm'
  | 'action'
  | 'quiet'
  | 'danger'
  | 'pill'
  | 'pill-quiet'
  | 'icon'
  | 'disc'
  | 'close'
  | 'send'
  | 'stop'
  | 'stop-edged'
  | 'row'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind: ButtonKind }

function classes(extra: string | undefined): string {
  return extra ? `button ${extra}` : 'button'
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { kind, className, type = 'button', children, ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} className={classes(className)} data-kind={kind} {...rest}>
      {kind === 'close' && children === undefined ? icon_close_small : children}
    </button>
  )
})

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { kind: ButtonKind }

// A button that goes somewhere, as All packs does: a link, in a button's kind.
export const ButtonLink = forwardRef<HTMLAnchorElement, LinkProps>(function ButtonLink(
  { kind, className, ...rest },
  ref,
) {
  return <a ref={ref} className={classes(className)} data-kind={kind} {...rest} />
})

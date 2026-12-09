// A system diagram as HTML. Where there is room it is a drawing on a canvas 960 units wide,
// scaled whole: dotted zones for where things run, a card for each part in its role's colour,
// square-cornered arrows that each say their verb, and a line on what happens when it fails.
// On a phone the same HTML is a column: each card, then where it leads.
import { assert } from '../shared/assert'

export const canvas_width = 960

export type Role = 'device' | 'board' | 'store' | 'agent' | 'cloud'
type Box = { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

export type Card = Box & {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly role: Role
}

export type Zone = Box & { readonly label: string; readonly cards: Card[] }

export type Arrow = {
  readonly from: string
  readonly to: string
  readonly says: string
  readonly role: Role
  readonly path: readonly (readonly [number, number])[]
  readonly at: readonly [number, number]
  readonly both?: boolean
}

export type Diagram = {
  readonly title: string
  readonly sub: string
  readonly height: number
  readonly zones: Zone[]
  readonly arrows: Arrow[]
  readonly foot: string
}

const percent = (part: number, whole: number) => `${((part / whole) * 100).toFixed(3)}%`

const place = (box: Box, frame: Box) =>
  `left:${percent(box.x - frame.x, frame.w)};top:${percent(box.y - frame.y, frame.h)};` +
  `width:${percent(box.w, frame.w)};height:${percent(box.h, frame.h)}`

// Where a card leads, said under it on a narrow screen.
function leads(diagram: Diagram, card: Card): string {
  const titles = new Map(diagram.zones.flatMap((z) => z.cards.map((c) => [c.id, c.title])))
  const lines = diagram.arrows
    .filter((arrow) => arrow.from === card.id && arrow.says)
    .map((arrow) => {
      const sign = arrow.both ? '↕' : '→'
      return `<li class="role-${arrow.role}">${arrow.says} ${sign} ${titles.get(arrow.to)}</li>`
    })
  return lines.length ? `<ul class="d-leads">${lines.join('')}</ul>` : ''
}

function card_html(diagram: Diagram, zone: Zone, card: Card): string {
  assert(card.x >= zone.x && card.x + card.w <= zone.x + zone.w, `${card.id} is in its zone`)
  assert(card.y >= zone.y && card.y + card.h <= zone.y + zone.h, `${card.id} is in its zone`)
  return `<div class="d-slot" style="${place(card, zone)}">
<div class="d-card role-${card.role}"><strong>${card.title}</strong><span>${card.body}</span></div>
${leads(diagram, card)}</div>`
}

function lines_svg(diagram: Diagram): string {
  const roles = [...new Set(diagram.arrows.map((arrow) => arrow.role))]
  const heads = roles.map(
    (role) =>
      `<marker id="head-${role}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" ` +
      `markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">` +
      `<path class="role-${role}" d="M1 1 9 5 1 9"/></marker>`,
  )
  const lines = diagram.arrows.map((arrow) => {
    const d = arrow.path.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ')
    const start = arrow.both ? ` marker-start="url(#head-${arrow.role})"` : ''
    const end = ` marker-end="url(#head-${arrow.role})"`
    return `<path class="role-${arrow.role}" d="${d}"${start}${end}/>`
  })
  return `<svg class="d-lines" viewBox="0 0 ${canvas_width} ${diagram.height}" aria-hidden="true">
<defs>${heads.join('')}</defs>${lines.join('')}</svg>`
}

export function diagram_html(name: string, diagram: Diagram): string {
  const canvas: Box = { x: 0, y: 0, w: canvas_width, h: diagram.height }
  const zones = diagram.zones.map((zone) => {
    const cards = zone.cards.map((card) => card_html(diagram, zone, card))
    const label = zone.label ? `<b>${zone.label}</b>` : ''
    const bare = zone.label ? '' : ' d-zone--bare'
    return `<div class="d-zone${bare}" style="${place(zone, canvas)}">${label}
${cards.join('\n')}</div>`
  })
  const says = diagram.arrows.filter((arrow) => arrow.says).map(
    (arrow) =>
      `<span class="d-says role-${arrow.role}" style="left:${percent(arrow.at[0], canvas.w)};` +
      `top:${percent(arrow.at[1], canvas.h)}">${arrow.says}</span>`,
  )
  return `<figure class="diagram" id="diagram-${name}">
<figcaption><strong>${diagram.title}</strong><span>${diagram.sub}</span></figcaption>
<div class="d-canvas" style="aspect-ratio:${canvas.w}/${canvas.h}">
${zones.join('\n')}
${lines_svg(diagram)}
${says.join('\n')}
</div>
<p class="d-foot">${diagram.foot}</p>
</figure>`
}

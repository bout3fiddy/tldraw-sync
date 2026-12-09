// What the drawer is told of the page it draws on, with each drawing: every shape there as one
// line, where it is, how big, how it looks, its words and its hash. So a simple drawing needs
// no reading of the scene first: the drawer places it beside what is there, and changes a shape
// by the hash it was told.

import { assert } from '../shared/assert'
import { page_of, place_of, shape_words, type SceneRecord } from './board_context'

// More shapes than these and the rest are left to a reading of the scene.
export const shapes_told_max = 150
const words_told_chars = 60
const looks = ['geo', 'color', 'fill', 'dash', 'size', 'font'] as const

function shape_line(shape: SceneRecord, at: { x: number; y: number }, hash: string | undefined) {
  const props = shape.props ?? {}
  const size =
    typeof props.w === 'number' && typeof props.h === 'number'
      ? ` ${Math.round(props.w)}x${Math.round(props.h)}`
      : typeof props.w === 'number'
        ? ` w${Math.round(props.w)}`
        : ''
  const look = looks.flatMap((key) => (typeof props[key] === 'string' ? [props[key]] : []))
  const words = shape_words(shape)
  const said = words === null ? '' : ` "${words.slice(0, words_told_chars)}"`
  const hashed = hash === undefined ? '' : ` #${hash}`
  const place = `${Math.round(at.x)},${Math.round(at.y)}${size}`
  return `${shape.id} ${shape.type ?? ''} at ${place} ${look.join(' ')}${said}${hashed}`
}

// The shapes of one page in reading order, and the base an edit of it is made from.
export function page_shapes_text(
  records: readonly SceneRecord[],
  hashes: Readonly<Record<string, string>>,
  page: string,
  base_sequence: number,
): string {
  assert(page.startsWith('page:'), 'a page is named by its id')
  assert(Number.isInteger(base_sequence) && base_sequence >= 0, 'a scene is read at a base')
  const by_id = new Map(records.map((record) => [record.id, record]))
  const mine = records
    .filter((record) => record.typeName === 'shape' && page_of(record, by_id) === page)
    .map((shape) => ({ shape, at: place_of(shape, by_id) }))
    .sort((a, b) => Math.round(a.at.y / 40) - Math.round(b.at.y / 40) || a.at.x - b.at.x)

  if (mine.length === 0) return `The page ${page} is empty, read at base_sequence ${base_sequence}.`

  const told = mine.slice(0, shapes_told_max)
  const lines = told.map(({ shape, at }) => shape_line(shape, at, hashes[shape.id]))
  const more = mine.length - told.length
  const rest = more > 0 ? [`… and ${more} more: read the scene for those.`] : []
  const right = Math.max(...mine.map(({ shape, at }) => at.x + Number(shape.props?.w ?? 0)))
  const foot = Math.max(...mine.map(({ shape, at }) => at.y + Number(shape.props?.h ?? 0)))
  return [
    `The page ${page} now, read at base_sequence ${base_sequence}: each shape as id, type, at`,
    'x,y, wxh, its look, its words, #its hash (the base_hash to change it by). It reaches about',
    `x ${Math.round(right)}, y ${Math.round(foot)}; shapes with no size here are as tall as`,
    'their words:',
    ...lines,
    ...rest,
  ].join('\n')
}

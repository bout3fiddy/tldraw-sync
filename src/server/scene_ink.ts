// Read-only historical stroke records for the isolated renderer control and synthetic fixtures.
import { segment_points_count } from '../shared/ink_points'
import type { TLRecord } from '@tldraw/tlschema'
import { assert } from '../shared/assert'
import { cleaned_page_id } from '../shared/canvas_types'
import {
  document_hash_pattern,
  proposal_coordinate_units_max,
  proposal_shapes_count_max,
  scene_stroke_ids_count_max,
} from '../shared/constants'
import { JsonReader } from '../shared/json_reader'
import { ink_stroke_types, type InkStroke, type SceneElement } from '../shared/scene_types'
import { record_valid } from './canvas_records'
import { ink_record } from './scene_records'

type Json = Record<string, unknown>
const ink_rotation_max = 1000

export function ink_strokes_read(
  reader: JsonReader,
  value: unknown,
  path: string,
  count: number,
): InkStroke[] {
  assert(count >= 0 && count <= scene_stroke_ids_count_max, 'held strokes are bounded')

  if (!Array.isArray(value) || value.length !== count) {
    reader.fail(path, `Expected the ${count} strokes this element names.`)
    return []
  }

  const strokes = value.map((item, index) => ink_stroke_read(reader, item, `${path}[${index}]`))
  assert(strokes.length === count, 'every held stroke was read')
  return strokes
}

function ink_stroke_read(reader: JsonReader, value: unknown, path: string): InkStroke {
  const source = reader.object(value, path, ['type', 'x', 'y', 'rotation', 'opacity', 'props'])
  const type = reader.choice(source, 'type', path, ink_stroke_types, true)
  const offset_max = proposal_coordinate_units_max
  const x = reader.number(source, 'x', path, -offset_max, offset_max)
  const y = reader.number(source, 'y', path, -offset_max, offset_max)
  const rotation = reader.number(source, 'rotation', path, -ink_rotation_max, ink_rotation_max)
  const opacity = reader.number(source, 'opacity', path, 0, 1)
  const props = source.props

  if (typeof props !== 'object' || props === null || Array.isArray(props)) {
    reader.fail(`${path}.props`, 'Expected the props of a tldraw pen stroke.')
    return { type, x, y, rotation, opacity, props: {} }
  }

  const stroke: InkStroke = { type, x, y, rotation, opacity, props: props as Json }

  if (reader.problem === null && !record_valid(probe_record(stroke), true)) {
    reader.fail(`${path}.props`, 'Expected the props of a tldraw pen stroke.')
  }

  assert(ink_stroke_types.includes(type), 'a held stroke is a pen stroke')
  assert(opacity >= 0 && opacity <= 1, 'a read opacity is a fraction')
  return stroke
}

function probe_record(stroke: InkStroke): TLRecord {
  const placed = { id: 'probe', index: 'a0', parent_id: cleaned_page_id, x: 0, y: 0 }
  const meta = { sketch_stroke: 'shape:probe', sketch_hash: '0'.repeat(16) }
  assert(document_hash_pattern.test(meta.sketch_hash), 'a probe has a well-formed source')
  return ink_record(stroke, 0, placed, meta)
}

export function ink_points_count(elements: readonly SceneElement[]): number {
  let count = 0

  for (const element of elements) {
    if (element.type === 'stroke') count += element.points.length

    if (element.type !== 'sketch' || element.ink === null) continue

    for (const stroke of element.ink) {
      const segments = Array.isArray(stroke.props.segments) ? stroke.props.segments : []

      for (const segment of segments as Array<Json | null>) {
        count += segment_points_count(segment)
      }
    }
  }

  assert(Number.isSafeInteger(count) && count >= 0, 'a count is a whole number')
  assert(elements.length <= proposal_shapes_count_max, 'elements are bounded')
  return count
}

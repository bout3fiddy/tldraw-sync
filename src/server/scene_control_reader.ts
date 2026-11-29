// Reads a scene's controls, and the conditions and taps of its elements, from untrusted JSON.
// Each is checked alone as it is read, and then against the others once the whole scene is
// in: every condition and tap names a control of this scene and values that control has. A
// scene that names anything else is refused before anything changes.

import { assert } from '../shared/assert'
import {
  native_view_controls_bytes_max,
  native_view_mark_bytes_max,
  scene_record_bytes_max,
  scene_conditions_count_max,
  scene_control_label_length_max,
  scene_control_options_count_max,
  scene_controls_count_max,
} from '../shared/constants'
import type { JsonReader, Json } from '../shared/json_reader'
import {
  control_id_pattern,
  control_values,
  control_value_pattern,
  scene_control_kinds,
  toggle_options,
  type SceneCondition,
  type SceneControl,
  type SceneControlOption,
  type SceneTap,
} from '../shared/scene_controls'
import type { SceneElement, SceneElementType } from '../shared/scene_types'

const keys_control = ['id', 'kind', 'label', 'options'] as const
const keys_option = ['value', 'label'] as const
const keys_condition = ['control', 'values'] as const
const keys_tap = ['control', 'value'] as const

// What a tap may be on: an element that is one shape of its own.
const tappable_types: readonly SceneElementType[] = ['text', 'geo', 'path', 'stroke', 'arrow']

// The controls of a scene. Left out, a scene has none: one view, as before controls existed.
export function scene_controls_read(reader: JsonReader, value: unknown): SceneControl[] {
  if (value === undefined || value === null) return []

  return controls_read(
    reader,
    value,
    'proposal.controls',
    scene_controls_count_max,
    scene_control_options_count_max,
  )
}

// The containing transport or saved record is already size bounded. Check the compact wire
// representation before allocating parsed lists. Deep malformed JSON must degrade, not throw.
const encoder = new TextEncoder()

function metadata_fits(reader: JsonReader, value: unknown, path: string, bytes_max: number) {
  assert(bytes_max < scene_record_bytes_max, 'view metadata is a field within a record')

  try {
    const json = JSON.stringify(value)

    if (json && json.length <= bytes_max && encoder.encode(json).length <= bytes_max) return true
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof TypeError)) throw error
  }

  reader.fail(path, `Expected JSON of at most ${bytes_max} UTF-8 bytes.`)
  return false
}

export function native_controls_read(reader: JsonReader, value: unknown): SceneControl[] {
  if (value === undefined) return []

  const budget = native_view_controls_bytes_max

  if (!metadata_fits(reader, value, 'view_controls.controls', budget)) return []

  // Every list item takes at least one serialized byte: no additional count policy.
  return controls_read(reader, value, 'view_controls.controls', budget, budget)
}

function controls_read(
  reader: JsonReader,
  value: unknown,
  path: string,
  controls_max: number,
  options_max: number,
): SceneControl[] {
  const items = reader.list(value, path, 0, controls_max)
  const controls = items.map((item, i) => control_read(reader, item, `controls[${i}]`, options_max))
  const ids = new Set(controls.map((control) => control.id))

  if (ids.size !== controls.length) reader.fail(path, 'Control ids must be unique.')

  assert(controls.length <= controls_max, 'controls are bounded')
  assert(ids.size === controls.length || reader.problem !== null, 'accepted ids are unique')
  assert(controls.length === items.length, 'no declaration is dropped')
  return controls
}

function control_read(reader: JsonReader, value: unknown, path: string, options_max: number) {
  const source = reader.object(value, path, keys_control)
  const id = reader.text(source, 'id', path, 40, null)

  if (!control_id_pattern.test(id)) {
    reader.fail(`${path}.id`, 'Expected an id of a letter, then up to 39 letters, digits, _ or -.')
  }

  const kind = reader.choice(source, 'kind', path, scene_control_kinds, true)
  const label = label_read(reader, source, path)

  if (kind === 'toggle') {
    if (source.options !== undefined) {
      reader.fail(`${path}.options`, 'A toggle is off, then on: it takes no options.')
    }

    return { id, kind, label, options: toggle_options.map((option) => ({ ...option })) }
  }

  const options = options_read(reader, source.options, `${path}.options`, options_max)
  assert(options.length <= options_max, 'options are bounded')
  assert(scene_control_kinds.includes(kind), 'a read kind is known')
  return { id, kind, label, options }
}

function label_read(reader: JsonReader, source: Json, path: string): string {
  const label = reader.text(source, 'label', path, scene_control_label_length_max, null)

  if (label.trim().length === 0 || /[\n\r]/.test(label)) {
    reader.fail(`${path}.label`, 'Expected a label of words on one line.')
  }

  assert(label.length <= scene_control_label_length_max, 'a read label is bounded')
  assert(!/[\n\r]/.test(label) || reader.problem !== null, 'a kept label is one line')
  return label
}

function options_read(reader: JsonReader, value: unknown, path: string, count_max: number) {
  const items = reader.list(value, path, 2, count_max)
  const options = items.map((item, index): SceneControlOption => {
    const place = `${path}[${index}]`
    const source = reader.object(item, place, keys_option)
    const option_value = reader.text(source, 'value', place, 40, null)

    if (!control_value_pattern.test(option_value)) {
      reader.fail(`${place}.value`, 'Expected a value of 1 to 40 letters, digits, _ or -.')
    }

    return { value: option_value, label: label_read(reader, source, place) }
  })

  if (new Set(options.map((option) => option.value)).size !== options.length) {
    reader.fail(path, 'Option values must be unique.')
  }

  assert(options.length <= count_max, 'options are bounded')
  assert(options.length >= 2 || reader.problem !== null, 'a control has two values or more')
  return options
}

// The conditions an element is shown under. Left out, it is always shown.
export function conditions_read(
  reader: JsonReader,
  source: Json,
  path: string,
  count_max = scene_conditions_count_max,
  values_max = scene_control_options_count_max,
) {
  const value = source.visible_when

  if (value === undefined || value === null) return []

  const place = `${path}.visible_when`
  const items = reader.list(value, place, 1, count_max)
  const conditions = items.map((item, index): SceneCondition => {
    const at = `${place}[${index}]`
    const condition = reader.object(item, at, keys_condition)
    const control = reader.text(condition, 'control', at, 40, null)
    const list = reader.list(condition.values, `${at}.values`, 1, values_max)
    const values = list.filter((entry): entry is string => typeof entry === 'string')

    if (values.length !== list.length || new Set(values).size !== values.length) {
      reader.fail(`${at}.values`, 'Expected different values of the control.')
    }

    return { control, values }
  })

  if (new Set(conditions.map((condition) => condition.control)).size !== conditions.length) {
    reader.fail(place, 'Name each control once: list every value it is shown for.')
  }

  assert(conditions.length <= count_max, 'conditions are bounded')
  assert(
    conditions.every((condition) => condition.values.length <= values_max),
    'the values of a condition are bounded',
  )
  return conditions
}

// What a tap on an element sets. Left out, a tap does nothing.
export function tap_read(reader: JsonReader, source: Json, path: string): SceneTap | null {
  const value = source.on_tap

  if (value === undefined || value === null) return null

  const place = `${path}.on_tap`
  const tap = reader.object(value, place, keys_tap)
  const control = reader.text(tap, 'control', place, 40, null)
  const chosen = reader.text(tap, 'value', place, 40, null)
  assert(control.length <= 40 && chosen.length <= 40, 'a read tap is bounded')
  return { control, value: chosen }
}

// Native marks use the same condition, tap and value vocabulary as scene elements. The page
// fails open for an invalid mark; the edit planner instead refuses the entire revision.
export function native_mark_read(
  reader: JsonReader,
  value: unknown,
  controls: readonly SceneControl[],
) {
  const budget = native_view_mark_bytes_max

  if (!metadata_fits(reader, value, 'view', budget)) return { when: [], tap: null }

  const source = reader.object(value, 'view', ['visible_when', 'on_tap'])
  const when = conditions_read(reader, source, 'view', budget, budget)
  const tap = tap_read(reader, source, 'view')
  const index = control_values(controls)

  for (const { control, values } of when) {
    const options = index.get(control)

    if (!options || !values.every((value) => options.has(value))) {
      reader.fail('view.visible_when', 'Expected declared controls and values.')
      break
    }
  }

  if (tap && !index.get(tap.control)?.has(tap.value)) {
    reader.fail('view.on_tap', 'Expected a declared control and value.')
  }

  assert(reader.problem !== null || when.length <= index.size, 'one predicate per declared control')
  return { when, tap }
}

// Every condition and tap names a control of this scene, and values that control has.
export function references_check(
  reader: JsonReader,
  elements: readonly SceneElement[],
  controls: readonly SceneControl[],
): void {
  assert(controls.length <= scene_controls_count_max, 'controls are bounded')
  const by_id = new Map(controls.map((control) => [control.id, control]))

  for (const [index, element] of elements.entries()) {
    const path = `elements[${index}]`

    for (const [place, condition] of element.visible_when.entries()) {
      const at = `${path}.visible_when[${place}]`
      values_check(reader, by_id.get(condition.control), condition.values, at)
    }

    if (element.on_tap === null) continue

    if (!tappable_types.includes(element.type)) {
      reader.fail(`${path}.on_tap`, 'A tap is on a text, geo, path, stroke or arrow element.')
    }

    values_check(
      reader,
      by_id.get(element.on_tap.control),
      [element.on_tap.value],
      `${path}.on_tap`,
    )
  }

  assert(by_id.size === controls.length || reader.problem !== null, 'control ids are unique')
}

function values_check(
  reader: JsonReader,
  control: SceneControl | undefined,
  values: readonly string[],
  path: string,
): void {
  assert(values.length <= scene_control_options_count_max, 'values are bounded')

  if (control === undefined) {
    reader.fail(`${path}.control`, 'Expected the id of a control of this scene.')
    return
  }

  assert(control.options.length <= scene_control_options_count_max, 'a control is bounded')

  if (!values.every((value) => control.options.some((option) => option.value === value))) {
    const known = control.options.map((option) => option.value)
    reader.fail(path, `Expected values of "${control.id}": ${known.join(', ')}.`)
  }

  assert(control.options.length >= 2, 'a control has at least two values')
}

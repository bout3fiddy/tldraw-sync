// Historical scene wire format, used only to prepare the native renderer control's input.
import type { CanvasRecord } from '../../../src/shared/canvas_types'
import { assert } from '../../../src/shared/assert'
import { interactive_scene_format, type InteractiveScene } from '../../../src/shared/canvas_types'
import {
  interactive_view_size_bytes_max,
  proposal_shapes_count_max,
} from '../../../src/shared/constants'
import { JsonReader } from '../../../src/shared/json_reader'
import {
  view_state_read,
  view_state_rest,
  view_states_count,
  type SceneControl,
  type ViewState,
} from '../../../src/shared/scene_controls'
import type { SceneElement } from '../../../src/shared/scene_types'
import { scene_controls_read } from '../../../src/server/scene_control_reader'
import { scene_elements_read } from '../../../src/server/scene_proposal'
import { view_records, view_taps } from '../../../src/server/scene_view_records'

export type LocalScene = {
  revision: number
  controls: SceneControl[]
  elements: SceneElement[]
  rest: ViewState
  states_count: number
}

export type SceneRefusal = 'too_large' | 'not_json' | 'format' | 'revision' | 'invalid'
type SceneRead = { ok: true; scene: LocalScene } | { ok: false; reason: SceneRefusal }

export function interactive_scene_read(text: string, revision: number): SceneRead {
  assert(Number.isSafeInteger(revision) && revision > 0, 'a scene belongs to a revision')

  if (text.length > interactive_view_size_bytes_max) return { ok: false, reason: 'too_large' }

  let body: unknown

  try {
    body = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'not_json' }
  }

  const scene = object_field(body, 'interactive') as Partial<InteractiveScene> | undefined

  if (object_field(scene, 'format') !== interactive_scene_format) {
    return { ok: false, reason: 'format' }
  }

  if (scene?.revision !== revision || object_field(body, 'revision') !== revision) {
    return { ok: false, reason: 'revision' }
  }

  if (!Array.isArray(scene.controls) || !scene.controls.length) {
    return { ok: false, reason: 'invalid' }
  }

  const reader = new JsonReader()
  const controls = scene_controls_read(reader, scene.controls)
  const elements = scene_elements_read(reader, scene.elements, 'held', controls)

  if (reader.problem !== null) return { ok: false, reason: 'invalid' }

  const rest = view_state_rest(controls)
  const states_count = view_states_count(controls)
  assert(states_count >= 2, 'a read scene has views to choose between')
  assert(elements.length <= proposal_shapes_count_max, 'scene bounded')
  return { ok: true, scene: { revision, controls, elements, rest, states_count } }
}

export function interactive_view(scene: LocalScene, state: ViewState) {
  const checked = view_state_read(scene.controls, state)
  assert(checked.ok, 'a view is projected only for a state of its scene')
  const records: CanvasRecord[] = view_records(scene.elements, checked.state)
  const taps = view_taps(scene.elements, checked.state)
  assert(taps.length <= scene.elements.length, 'at most one tap for each element')
  return { records, taps }
}

export function view_state_with(
  scene: LocalScene,
  state: ViewState,
  control: string,
  value: string,
) {
  const read = view_state_read(scene.controls, { ...state, [control]: value })
  return read.ok ? read.state : null
}

export function view_state_same(a: ViewState, b: ViewState): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

export function view_state_key(scene: LocalScene, state: ViewState): string {
  const values = scene.controls.map((control) => state[control.id] ?? '')
  assert(
    values.every((value) => value.length > 0),
    'a state names every control',
  )
  return values.join('/')
}

export function scene_envelope(elements: readonly SceneElement[]) {
  assert(elements.length <= proposal_shapes_count_max, 'a scene is bounded')
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }

  for (const element of elements) {
    if (element.type === 'geo') {
      add(element.x, element.y)
      add(element.x + element.w, element.y + element.h)
    } else if (element.type === 'text') {
      add(element.x, element.y)
      add(element.x + (element.w ?? 0), element.y)
    } else if (element.type === 'path' || element.type === 'stroke') {
      for (const point of element.points) add(point.x, point.y)
    } else if (element.type === 'sketch') {
      add(element.x ?? 0, element.y ?? 0)
      add((element.x ?? 0) + (element.w ?? 0), (element.y ?? 0) + (element.h ?? 0))
    } else if (element.type === 'arrow') {
      for (const end of [element.from, element.to]) if (end.kind === 'point') add(end.x, end.y)
    }
  }

  if (!Number.isFinite(x0) || !Number.isFinite(y1)) return null

  assert(x1 >= x0 && y1 >= y0, 'an envelope has no negative extent')
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

function object_field(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined

  return Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined
}

// Only this projection of the document can enter a revision. Apply it to the live document,
// never to a saved document image: its marker and unrelated fields have independent lifetimes.
import { TLDOCUMENT_ID } from '@tldraw/tlschema'
import { assert } from '../shared/assert'
import { native_view_controls_bytes_max } from '../shared/constants'
import { JsonReader, type Json } from '../shared/json_reader'
import { view_controls_key } from '../shared/native_views'
import { scene_controls_write, type SceneControlJson } from '../shared/scene_controls'
import { record_hash, record_hash_pattern, type SceneRecord } from './native_scene_ledger'
import { native_controls_read } from './scene_control_reader'

export type ControlsEdit = { controls: SceneControlJson[]; base_hash: string }

export function controls_edit_read(value: unknown): ControlsEdit | string {
  const reader = new JsonReader()
  const source = reader.object(value, 'view_controls', ['controls', 'base_hash'])
  const hash = source.base_hash

  if (typeof hash !== 'string' || !record_hash_pattern.test(hash)) {
    return 'view_controls.base_hash must come from whiteboard-scene'
  }

  if (!Array.isArray(source.controls)) return 'view_controls.controls must be an array'

  const controls = native_controls_read(reader, source.controls)

  if (reader.problem) return `${reader.problem.path}: ${reader.problem.message}`

  assert(controls.length === source.controls.length, 'the edit retains every supplied control')
  return { controls: scene_controls_write(controls), base_hash: hash }
}

// An absent field and a stored empty list must undo to their exact earlier forms.
export function controls_image(controls?: SceneControlJson[]): SceneRecord {
  assert((controls?.length ?? 0) < native_view_controls_bytes_max, 'journal lists are bounded')
  return { id: TLDOCUMENT_ID, typeName: view_controls_key, ...(controls && { controls }) }
}

export function controls_project(document: SceneRecord | null): SceneRecord | null {
  if (document?.id !== TLDOCUMENT_ID || document.typeName !== 'document') return null

  const controls = (document.meta as Json | undefined)?.[view_controls_key]

  if (controls === undefined) return controls_image()

  if (!Array.isArray(controls)) return null

  const reader = new JsonReader()
  const read = native_controls_read(reader, controls)

  if (reader.problem) return null

  assert(read.length === controls.length, 'only a complete projection enters the journal')
  return controls_image(controls as SceneControlJson[])
}

export function controls_snapshot(image: SceneRecord): ControlsEdit {
  assert(image.id === TLDOCUMENT_ID, 'the token describes the board document’s controls')
  assert(image.typeName === view_controls_key, 'only the controls field is exposed')
  return {
    controls: (image.controls as SceneControlJson[] | undefined) ?? [],
    base_hash: record_hash(image),
  }
}

export function controls_merge(document: SceneRecord, image: SceneRecord): SceneRecord {
  assert(document.id === TLDOCUMENT_ID, 'a controls edit targets the singleton document')
  assert(image.typeName === view_controls_key, 'only the controls field is restored')
  assert(image.id === document.id, 'a projection can only be merged into its source')
  const meta = { ...(document.meta as Json) }

  if (image.controls === undefined) delete meta[view_controls_key]
  else meta[view_controls_key] = image.controls

  return { ...document, meta }
}

export function controls_image_valid(value: unknown): boolean {
  const reader = new JsonReader()
  const image = reader.object(value, 'controls image', ['id', 'typeName', 'controls'])

  if (image.id !== TLDOCUMENT_ID || image.typeName !== view_controls_key) return false

  if (image.controls !== undefined && !Array.isArray(image.controls)) return false

  native_controls_read(reader, image.controls)
  return reader.problem === null
}

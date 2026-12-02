// Add or move the same labeled rectangle through the native host interface.
import { expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import type { Cli } from './whiteboard_board'

export function marker_write(root: string, bound: Cli, name: string, x: number): string {
  const read = bound('scene', '--out', path.join(root, `scene-${name}`))
  expect(read.code).toBe('scene_read')
  const scene = JSON.parse(fs.readFileSync(read.scene_path, 'utf8'))
  const marker = scene.records.find(
    (r: { meta?: { fixture?: string } }) => r.meta?.fixture === name,
  )
  const page = scene.records.find((r: { typeName: string }) => r.typeName === 'page')
  const props = {
    w: 120,
    h: 80,
    geo: 'rectangle',
    dash: 'solid',
    growY: 0,
    flipX: false,
    flipY: false,
    url: '',
    scale: 1,
    color: 'green',
    labelColor: 'black',
    fill: 'solid',
    size: 'm',
    font: 'sans',
    align: 'middle',
    verticalAlign: 'middle',
    richText: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: name }] }],
    },
  }
  const record = marker
    ? { ...marker, x }
    : {
        id: 'shape:new-marker',
        typeName: 'shape',
        type: 'geo',
        parentId: page.id,
        index: 'a2',
        x,
        y: 200,
        rotation: 0,
        opacity: 1,
        isLocked: false,
        meta: { fixture: name },
        props,
      }
  const edit = {
    base_sequence: scene.base_sequence,
    adds: marker ? [] : [record],
    updates: marker ? [{ record, base_hash: scene.hashes[marker.id] }] : [],
    deletes: [],
  }
  const file = path.join(root, `edit-${name}.json`)
  fs.writeFileSync(file, JSON.stringify(edit))
  const written = bound('edit', '--file', file)
  expect(written.code, written.message).toBe('edit_written')
  return marker?.id ?? written.minted[0].id
}

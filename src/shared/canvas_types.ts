import type { SceneControlJson } from './scene_controls'

// Page-space rectangle rendered by the Mac stage in a PNG.
export type SketchBounds = { x: number; y: number; w: number; h: number }

// Historical wire types retained for the isolated renderer control and synthetic view fixtures.
export const cleaned_page_id = 'page:page'
export type CanvasRecord = { id: string; typeName: string }
export const interactive_scene_format = 'tldraw-sync.interactive.v1'
export type InteractiveScene = {
  format: typeof interactive_scene_format
  revision: number
  controls: SceneControlJson[]
  elements: Array<Record<string, unknown>>
}

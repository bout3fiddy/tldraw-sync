import { Box, getSvgAsImage, type Editor, type TLShapeId } from 'tldraw'
import { dot_gap_px, dot_radius_px } from './dot_grid'

// Draw the same page-anchored dots as Surface, without sampling its DOM or any board chrome.
// Only trusted numeric geometry enters the SVG. The native exporter supplies the shape layers.
export async function region_png(editor: Editor, ids: TLShapeId[], bounds: Box, scale: number) {
  const width = Math.round(bounds.w * scale)
  const height = Math.round(bounds.h * scale)
  const result = await editor.getSvgElement(ids, { bounds, scale, padding: 0, background: false })

  if (!result) throw Error('The area is no longer available. Choose it again.')

  const svg = result.svg
  const gap = dot_gap_px(scale) / scale
  const radius = dot_radius_px / scale
  const attrs = `x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}"`
  const grid = editor.getInstanceState().isGridMode
    ? `<defs><pattern id="crop-grid" width="${gap}" height="${gap}" x="${-gap / 2}" ` +
      `y="${-gap / 2}" patternUnits="userSpaceOnUse"><circle cx="${gap / 2}" cy="${gap / 2}" ` +
      `r="${radius}" fill="#1d1d1d"/></pattern></defs><rect ${attrs} ` +
      `fill="url(#crop-grid)" opacity="${0.22 * Math.min(1, scale)}"/>`
    : ''
  svg.insertAdjacentHTML('afterbegin', `<rect ${attrs} fill="#fff"/>${grid}`)
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  const source = new XMLSerializer().serializeToString(svg)
  const blob = await getSvgAsImage(source, { type: 'png', width, height, pixelRatio: 1 })

  if (!blob) throw Error('Could not render this area. Choose a smaller area.')

  return blob
}

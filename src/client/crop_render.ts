import { Box, getSvgAsImage, type Editor, type TLShapeId } from 'tldraw'
import { dot_gap_px, grid_tile } from './dot_grid'

// Draw the same page-anchored squared paper as Surface, without sampling its DOM or any board
// chrome. Only trusted numeric geometry enters the SVG. The native exporter supplies the shape
// layers.
export async function region_png(
  editor: Editor,
  ids: TLShapeId[],
  bounds: Box,
  scale: number,
  overlay = '',
) {
  const width = Math.round(bounds.w * scale)
  const height = Math.round(bounds.h * scale)
  const result = await editor.getSvgElement(ids, { bounds, scale, padding: 0, background: false })

  if (!result) throw Error('The area is no longer available. Choose it again.')

  const svg = result.svg
  const { size, minor, major } = grid_tile(dot_gap_px(scale) / scale)
  const line = `fill="none" stroke="#26231e" stroke-width="${1 / scale}"`
  const faded = Math.min(1, scale)
  const attrs = `x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}"`
  const grid = editor.getInstanceState().isGridMode
    ? `<defs><pattern id="crop-grid" width="${size}" height="${size}" ` +
      `patternUnits="userSpaceOnUse"><path d="${minor}" ${line} opacity="0.1"/>` +
      `<path d="${major}" ${line} opacity="0.17"/></pattern></defs><rect ${attrs} ` +
      `fill="url(#crop-grid)" opacity="${faded}"/>`
    : ''
  svg.insertAdjacentHTML('afterbegin', `<rect ${attrs} fill="#fff"/>${grid}`)

  if (overlay !== '') svg.insertAdjacentHTML('beforeend', overlay)

  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  const source = new XMLSerializer().serializeToString(svg)
  const blob = await getSvgAsImage(source, { type: 'png', width, height, pixelRatio: 1 })

  if (!blob) throw Error('Could not render this area. Choose a smaller area.')

  return blob
}

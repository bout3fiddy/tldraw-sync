// How a screen draws a card (`src/shared/card_geo.ts`): tldraw's geo shape with a path of its
// own, so everything else about it, its words, fill, dash, resizing and picture, is tldraw's.

import { GeoShapeUtil, PathBuilder, type TLGeoShape } from 'tldraw'
import { assert } from '../shared/assert'
import { card_corner, card_geo, card_pull } from '../shared/card_geo'

// Each corner is one curve from the end of one side to the start of the next, its two control
// points pulled `card_pull` of the way towards the corner.
export function card_path(w: number, h: number, shape: TLGeoShape): PathBuilder {
  assert(w >= 1 && h >= 1, 'tldraw clamps a geo shape to at least one unit')
  const r = Math.min(card_corner * shape.props.scale, w / 2, h / 2)
  const c = r * (1 - card_pull)
  const isFilled = shape.props.fill !== 'none'
  return new PathBuilder()
    .moveTo(r, 0, { geometry: { isFilled } })
    .lineTo(w - r, 0)
    .cubicBezierTo(w, r, w - c, 0, w, c)
    .lineTo(w, h - r)
    .cubicBezierTo(w - r, h, w, h - c, w - c, h)
    .lineTo(r, h)
    .cubicBezierTo(0, h - r, c, h, 0, h - c)
    .lineTo(0, r)
    .cubicBezierTo(r, 0, 0, c, c, 0)
    .close()
}

export const CardGeoShapeUtil = GeoShapeUtil.configure({
  customGeoTypes: {
    [card_geo]: { getPath: card_path, snapType: 'polygon', icon: 'geo-rectangle' },
  },
})

// A card: a rectangle with the board's round corners, drawn by tldraw as any geo shape is, with
// its colour, fill, dash and words. It is one more value of tldraw's geo style, so a schema that
// reads a scene, on a screen or on the Mac, knows it once this module is loaded: the value is
// added to the style itself, which every schema's shape check reads when it runs.
//
// A screen that has not loaded this refuses a card, so the page and the board load it together.

import { GeoShapeGeoStyle } from '@tldraw/tlschema'
import { assert } from './assert'

export const card_geo = 'card'

// The corner, in page units at scale 1. A card's corner keeps nearer the corner than an arc of
// the same radius would, as the board's own cards do, so it is drawn a little wider.
export const card_corner = 36
export const card_pull = 0.78

// tldraw's types list only its own values; it widens the style the same way for its own
// custom geo types.
const geo_style: { addValues(...values: string[]): void; readonly values: readonly string[] } =
  GeoShapeGeoStyle
geo_style.addValues(card_geo)
assert(geo_style.values.includes(card_geo), 'tldraw knows the card')

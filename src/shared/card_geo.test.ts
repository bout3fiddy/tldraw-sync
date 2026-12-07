import { expect, test } from 'bun:test'
import { createTLSchema, createShapeId, toRichText } from '@tldraw/tlschema'
import { card_geo } from './card_geo'

const shape = (geo: string) => ({
  typeName: 'shape',
  id: createShapeId('card'),
  type: 'geo',
  parentId: 'page:page',
  index: 'a1',
  x: 0,
  y: 0,
  rotation: 0,
  isLocked: false,
  opacity: 1,
  meta: {},
  props: {
    geo,
    w: 240,
    h: 120,
    growY: 0,
    dash: 'solid',
    fill: 'semi',
    color: 'green',
    labelColor: 'black',
    size: 'm',
    font: 'sans',
    align: 'middle',
    verticalAlign: 'middle',
    richText: toRichText('A card'),
    url: '',
    scale: 1,
    flipX: false,
    flipY: false,
  },
})

test('a schema made before or after the card is known takes a card and nothing unknown', () => {
  const schema = createTLSchema()
  const check = (geo: string) => () => schema.types.shape.validate(shape(geo))
  expect(check(card_geo)).not.toThrow()
  expect(check('rectangle')).not.toThrow()
  expect(check('rounded')).toThrow()
})

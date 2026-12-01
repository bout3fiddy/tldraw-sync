import { expect, test } from 'bun:test'
import { crop_dimensions_valid, crop_edge_max, crop_pixels_max } from './chat_crop'
import { picture_shrink, picture_size } from './picture_fit'

test('an iPad screenshot is fitted whole, in either orientation, and keeps its shape', () => {
  for (const [width, height] of [
    [2360, 1640],
    [1640, 2360],
    [2732, 2048],
    [2048, 2732],
    [1179, 2556],
  ] as const) {
    const size = picture_size(width, height)!
    expect(crop_dimensions_valid(size.width, size.height)).toBe(true)
    expect(Math.abs(size.width / size.height - width / height)).toBeLessThan(0.005)

    // As large as the limits allow: within a row or column of pixels of one of them.
    const full =
      size.width * size.height > crop_pixels_max * 0.99 ||
      Math.max(size.width, size.height) >= crop_edge_max - 1
    expect(full).toBe(true)
  }
})

test('a small picture is sent as it is, and nothing is ever enlarged', () => {
  expect(picture_size(200, 160)).toEqual({ width: 200, height: 160 })
  expect(picture_size(1, 1)).toEqual({ width: 1, height: 1 })
  expect(picture_size(1024, 1024)).toEqual({ width: 1024, height: 1024 })
})

test('what is not a picture size has none', () => {
  for (const [width, height] of [
    [0, 10],
    [10, -1],
    [10.5, 10],
    [Number.NaN, 10],
    [Number.POSITIVE_INFINITY, 10],
    [2 ** 53, 10],
    [10, 10_000],
  ] as const) {
    expect(picture_size(width, height)).toBeNull()
  }
})

test('seeded sizes always fit, and shrinking converges on any byte budget', () => {
  let state = 7
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state / 2 ** 32
  }

  for (let round = 0; round < 2000; round++) {
    const width = 1 + Math.floor(random() * 9000)
    const height = 1 + Math.floor(random() * 9000)
    const size = picture_size(width, height)

    if (size === null) continue

    expect(crop_dimensions_valid(size.width, size.height)).toBe(true)

    // A picture that costs four bytes a pixel, whatever its size, against a budget.
    const budget = 1000 + Math.floor(random() * 500_000)
    let shrink = 1
    let attempts = 0
    let fitted = size

    while (fitted.width * fitted.height * 4 > budget && attempts < 8) {
      shrink = picture_shrink(shrink, fitted.width * fitted.height * 4, budget)
      fitted = picture_size(width, height, shrink)!
      attempts += 1
    }

    expect(fitted.width * fitted.height * 4 <= budget || fitted.width * fitted.height <= 4).toBe(
      true,
    )
    expect(attempts).toBeLessThan(8)
  }
})

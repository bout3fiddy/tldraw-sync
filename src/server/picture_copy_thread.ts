// The thread a board makes its pictures' copies on (`picture_copies.ts`): one job at a time,
// each answered by its number.

import { assert } from '../shared/assert'
import { png_scale } from './png_scale'

type Job = { readonly id: number; readonly png: Uint8Array; readonly width: number }

const thread = globalThis as unknown as {
  onmessage: (event: MessageEvent<Job>) => void
  postMessage: (made: { id: number; copy: Uint8Array | null }) => void
}

thread.onmessage = ({ data }) => {
  assert(Number.isInteger(data.id) && data.id >= 1, 'a job has a number')
  assert(data.png instanceof Uint8Array, 'a job carries the picture')
  thread.postMessage({ id: data.id, copy: png_scale(data.png, data.width) })
}

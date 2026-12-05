// Copies of a board's pictures at the widths pages draw them (`shared/board_picture.ts`),
// made on a thread of their own. A board of screenshots asks for dozens at once as it opens,
// and each takes tens of milliseconds to make: on the board's own thread that would hold up
// every stroke while they were made. A copy is kept once made, up to a bound in bytes, and a
// copy asked for again while it is being made waits for the same one.

import { assert } from '../shared/assert'
import { picture_hash_pattern } from '../shared/board_picture'

// Kept copies, newest use last; the oldest go first past this many bytes.
export const copies_kept_bytes_max = 48 * 1024 * 1024
// Copies being made or waiting to be. Past this, a page is told to ask again.
export const copies_making_max = 256

// The copy, or why there is none: the picture cannot be read, or too many are being made.
export type Copy = Uint8Array | 'unreadable' | 'busy'

type Job = { readonly id: number; readonly png: Uint8Array; readonly width: number }
type Made = { readonly id: number; readonly copy: Uint8Array | null }
type Waiter = {
  readonly done: (copy: Uint8Array | null) => void
  readonly fail: (failure: Error) => void
}
// Bun's own: whether a thread keeps the process alive.
type Held = { ref(): void; unref(): void }

export class PictureCopies {
  private thread: Worker | null = null
  private readonly kept = new Map<string, Uint8Array>()
  private kept_bytes = 0
  private readonly making = new Map<string, Promise<Uint8Array | null>>()
  private readonly waiters = new Map<number, Waiter>()
  private jobs_count = 0

  // The picture `hash`, `width` pixels wide. `read` gives its bytes, and is asked only when
  // the copy is neither kept nor being made, before anything is awaited.
  async copy(hash: string, width: number, read: () => Uint8Array | null): Promise<Copy> {
    assert(picture_hash_pattern.test(hash), 'a copy is of a picture named by its hash')
    assert(Number.isInteger(width) && width >= 1, 'a copy has a width')
    const key = `${hash}:${width}`
    const kept = this.kept.get(key)

    if (kept !== undefined) {
      this.kept.delete(key)
      this.kept.set(key, kept)
      return kept
    }

    let made = this.making.get(key)

    if (made === undefined) {
      if (this.making.size >= copies_making_max) return 'busy'

      const png = read()

      if (png === null) return 'unreadable'

      made = this.make(key, png, width)
    }

    return (await made) ?? 'unreadable'
  }

  private async make(key: string, png: Uint8Array, width: number): Promise<Uint8Array | null> {
    assert(!this.making.has(key), 'a copy is made once at a time')
    assert(png.byteLength > 0 && width >= 1, 'a copy is made of a picture, to a width')
    const made = this.send(png, width)
    this.making.set(key, made)

    try {
      const copy = await made

      if (copy !== null) this.keep(key, copy)

      return copy
    } finally {
      this.making.delete(key)
    }
  }

  private send(png: Uint8Array, width: number): Promise<Uint8Array | null> {
    const id = (this.jobs_count += 1)
    const thread = this.thread_ready()
    assert(Number.isSafeInteger(id) && id >= 1, 'a job is numbered from one')
    assert(!this.waiters.has(id), 'every job has its own number')
    return new Promise((done, fail) => {
      this.waiters.set(id, { done, fail })
      ;(thread as unknown as Held).ref()
      thread.postMessage({ id, png, width } satisfies Job)
    })
  }

  private keep(key: string, copy: Uint8Array): void {
    assert(copy.byteLength > 0, 'a copy has bytes')

    if (copy.byteLength > copies_kept_bytes_max) return

    this.kept.set(key, copy)
    this.kept_bytes += copy.byteLength

    for (const [old, bytes] of this.kept) {
      if (this.kept_bytes <= copies_kept_bytes_max) break

      this.kept.delete(old)
      this.kept_bytes -= bytes.byteLength
    }

    assert(this.kept_bytes <= copies_kept_bytes_max, 'kept copies are bounded in bytes')
  }

  // The thread, started when first needed. It keeps the process alive only while a copy is
  // waited for. When it fails, every copy it was making fails with it, and the next copy
  // starts a new one.
  private thread_ready(): Worker {
    if (this.thread !== null) return this.thread

    const thread = new Worker(new URL('./picture_copy_thread.ts', import.meta.url).href)
    thread.onmessage = ({ data }: MessageEvent<Made>) => {
      const waiter = this.waiters.get(data.id)
      assert(waiter !== undefined, 'a copy answers a job that waits for it')
      this.waiters.delete(data.id)

      if (this.waiters.size === 0) (thread as unknown as Held).unref()

      waiter.done(data.copy === null ? null : new Uint8Array(data.copy))
    }
    thread.onerror = (event) => {
      thread.terminate()
      this.thread = null
      const failure = new Error(`Pictures could not be copied: ${event.message}`)

      for (const waiter of this.waiters.values()) waiter.fail(failure)

      this.waiters.clear()
    }
    this.thread = thread
    assert(this.waiters.size === 0, 'a new thread has no jobs yet')
    return thread
  }
}

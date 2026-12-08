// A small picture of each page of a board, for the list of pages. A picture is drawn again only
// once something on its page has changed, here or on another screen, and only while the list is
// open: a board that is never turned costs nothing.
//
// Pictures are fetched no wider than they are drawn, so a page of screenshots is drawn from
// small copies, not from the files themselves.

import { atom, Box, type Editor, type TLPageId, type TLRecord } from 'tldraw'

// The picture's longest side, in device pixels: a tile is about 224 points across, twice that
// on a sharp screen.
const shot_px = 480
const shot_padding = 24

// Each page's picture as an address the list can show, or none for a blank page.
export type Shots = ReadonlyMap<string, string | null>

export class PageThumbs {
  readonly shots = atom<Shots>('page shots', new Map())
  private readonly dirty = new Set<string>()
  private everything = true
  private running: Promise<void> | null = null
  private disposed = false
  private readonly stop: () => void

  constructor(private readonly editor: Editor) {
    this.stop = editor.store.listen(({ changes }) => this.heard(changes), {
      scope: 'document',
    })
  }

  // Draw every page whose picture is missing or out of date, one after another.
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve()

    this.running ??= this.drain().finally(() => {
      this.running = null
    })
    return this.running
  }

  dispose() {
    this.disposed = true
    this.stop()

    for (const url of this.shots.get().values()) if (url !== null) URL.revokeObjectURL(url)

    this.shots.set(new Map())
  }

  private async drain() {
    for (let round = 0; round < 4 && !this.disposed; round++) {
      const pages = this.editor.getPages().map((page) => page.id)
      const held = this.shots.get()
      const due = pages.filter((id) => this.everything || this.dirty.has(id) || !held.has(id))
      this.everything = false

      if (due.length === 0) break

      for (const id of due) {
        if (this.disposed) return

        this.dirty.delete(id)
        const url = await this.draw(id as TLPageId).catch(() => null)
        this.keep(id, url, pages)
      }
    }
  }

  private keep(id: string, url: string | null, pages: readonly string[]) {
    if (this.disposed) {
      if (url !== null) URL.revokeObjectURL(url)
      return
    }

    const next = new Map(this.shots.get())
    const before = next.get(id)

    if (before) URL.revokeObjectURL(before)

    next.set(id, url)

    // A page that has gone takes its picture with it.
    for (const [gone, shot] of next) {
      if (pages.includes(gone)) continue

      if (shot) URL.revokeObjectURL(shot)

      next.delete(gone)
    }

    this.shots.set(next)
  }

  // tldraw's export draws shapes from any page, not only the one in front, so the board's own
  // canvas draws each page's picture.
  private async draw(page: TLPageId): Promise<string | null> {
    const { editor } = this

    if (!editor.getPage(page)) return null

    const ids = editor.getSortedChildIdsForParent(page)
    const boxes = ids.flatMap((id) => editor.getShapeMaskedPageBounds(id) ?? [])

    if (boxes.length === 0) return null

    const box = Box.Common(boxes)
    const side = Math.max(box.w, box.h) + 2 * shot_padding
    const scale = Math.min(1, shot_px / Math.max(side, 1))
    const image = await editor.toImage(ids, {
      format: 'png',
      scale,
      pixelRatio: 1,
      padding: shot_padding,
      background: false,
    })
    return URL.createObjectURL(image.blob)
  }

  // Which pages a change touched. A shape whose page cannot be found any more could have been
  // on any of them.
  private heard(changes: {
    added: Record<string, TLRecord>
    updated: Record<string, [TLRecord, TLRecord]>
    removed: Record<string, TLRecord>
  }) {
    const touched = [
      ...Object.values(changes.added),
      ...Object.values(changes.updated).flatMap(([from, to]) => [from, to]),
      ...Object.values(changes.removed),
    ]

    for (const record of touched) {
      if (record.typeName === 'page') {
        this.dirty.add(record.id)
        continue
      }

      if (record.typeName !== 'shape') continue

      const page = this.page_of(record.parentId)

      if (page === null) this.everything = true
      else this.dirty.add(page)
    }
  }

  private page_of(parent: string): string | null {
    let at = parent

    for (let depth = 0; depth < 64; depth++) {
      if (at.startsWith('page:')) return at

      const above = this.editor.store.get(at as TLRecord['id'])

      if (!above || above.typeName !== 'shape') return null

      at = above.parentId
    }

    return null
  }
}

// A board kept as a file, to be opened with no Mac behind it (`demo_page.tsx`): its drawing as
// tldraw keeps a store, and its pictures in a folder beside the file. The file is read whole and
// checked before any of it is shown. A picture is shown only from that folder, so the file can
// make the page fetch nothing else.

import type { TLAssetStore, TLStoreSnapshot } from 'tldraw'
import { assert } from '../shared/assert'

export const demo_format = 'tldraw-sync.demo.1'
export const demo_chars_max = 8 * 1024 * 1024
export const demo_records_max = 4096

// A board's name in the address, which is also its folder beside the page.
const name_pattern = /^[a-z0-9][a-z0-9-]{0,39}$/
// tldraw takes a relative address for a picture only when it begins with a slash or a dot.
const picture_pattern = /^\.\/pictures\/[0-9a-f]{16,64}\.(png|webp|jpg)$/
const kinds = new Set(['document', 'page', 'shape', 'binding', 'asset'])

export type DemoBoard = { readonly name: string; readonly snapshot: TLStoreSnapshot }

export const demo_name_valid = (name: string): boolean => name_pattern.test(name)

// Where a board's folder is, beside the page that opens it.
export function demo_folder(name: string, page: string): URL {
  assert(demo_name_valid(name), 'a board is named by its folder')
  return new URL(`boards/${name}/`, page)
}

type Plain = Record<string, unknown>
const plain = (value: unknown): value is Plain =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const picture_held = (record: Plain): boolean =>
  plain(record.props) &&
  typeof record.props.src === 'string' &&
  picture_pattern.test(record.props.src)

// The board in a file, or null when it is not one: nothing of a file that fails is shown.
export function demo_board_read(name: string, value: unknown): DemoBoard | null {
  if (!demo_name_valid(name) || !plain(value) || value.format !== demo_format) return null

  if (!plain(value.snapshot)) return null

  const { store, schema } = value.snapshot

  if (!plain(store) || !plain(schema)) return null

  const records = Object.entries(store)

  if (records.length === 0 || records.length > demo_records_max) return null

  for (const [id, record] of records) {
    if (!plain(record) || record.id !== id || typeof record.typeName !== 'string') return null

    if (!kinds.has(record.typeName)) return null

    if (record.typeName === 'asset' && !picture_held(record)) return null
  }

  return { name, snapshot: { store, schema } as unknown as TLStoreSnapshot }
}

export async function demo_board_fetch(name: string, page: string): Promise<DemoBoard | null> {
  const response = await fetch(new URL('board.json', demo_folder(name, page)), {
    credentials: 'omit',
  })

  if (!response.ok) return null

  const text = await response.text()

  if (text.length > demo_chars_max) return null

  try {
    return demo_board_read(name, JSON.parse(text))
  } catch {
    return null
  }
}

// Pictures come from the board's folder, and none can be added.
export function demo_assets(folder: URL): TLAssetStore {
  assert(folder.pathname.endsWith('/'), 'pictures are found in a folder')
  return {
    upload: async () => {
      throw new Error('Pictures cannot be added to this board.')
    },
    resolve: (asset) => {
      const src = asset.props.src
      return typeof src === 'string' && picture_pattern.test(src) ? new URL(src, folder).href : null
    },
  }
}

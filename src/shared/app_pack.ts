// The app as the handshake server serves it. A handshake server is an address under
// tldraw-sync.com, and anything a computer could serve there as a page or a script would run as
// tldraw-sync.com's own: so the handshake server serves the app itself, from a copy of ours, and a
// computer behind it answers only with data. Which copy is named by the app's id: a digest of its
// files, the same for a build on a Mac as for the release built from the same source, as the build
// is reproducible. Each build of ours is published as a pack (release.yml) that the handshake
// server fetches by that id, checks against it, and keeps. The copies a build keeps compressed
// beside a file (.gz, .br) are not the app: the handshake server's network compresses for itself,
// and gzip's own differ from machine to machine.

import { assert } from './assert'
import { generation_valid } from './generation'

export type AppFile = { readonly path: string; readonly bytes: Uint8Array }
// The build a Mac runs, by its id, and the generation its pages carry (generation.ts).
// `direct`: the Mac running this build meets its devices itself (server/direct.ts), and its
// handshake server carries nothing of its board.
export type App = {
  readonly id: string
  readonly generation: string | null
  readonly direct?: boolean
}
export type AppFiles = ReadonlyMap<string, Uint8Array>

export const app_id_pattern = /^[0-9a-f]{64}$/
export const app_files_max = 1024
export const app_bytes_max = 16 * 1024 * 1024
const index_bytes_max = 256 * 1024
const magic = new TextEncoder().encode('tldraw-sync app 1\n')

// A path of the app: absolute, plain parts, none of them hidden or leading up or out.
const path_pattern = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}){1,8}$/

// Whether a file the build made is part of the app.
export function app_path(path: string): boolean {
  assert(typeof path === 'string', 'a path is text')
  return path.length <= 512 && path_pattern.test(path) && !/\.(gz|br)$/.test(path)
}

// The app's files out of what the build made, in one order: by path.
export function app_files<T extends { readonly bytes: Uint8Array }>(
  built: ReadonlyMap<string, T>,
): AppFile[] {
  const files = [...built]
    .filter(([path]) => app_path(path))
    .map(([path, file]) => ({ path, bytes: file.bytes }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  assert(files.length <= app_files_max, 'an app has a bounded number of files')
  assert(files.every((f, i) => i === 0 || files[i - 1]!.path < f.path), 'one order, no twins')
  return files
}

// The id: the digest of the list of each file's digest and path, as sha256sum writes it.
export async function app_id(files: readonly AppFile[]): Promise<string> {
  assert(files.length > 0 && files.length <= app_files_max, 'an app has files')
  assert(files.every((f, i) => i === 0 || files[i - 1]!.path < f.path), 'files come in order')
  let listing = ''
  for (const file of files) listing += `${await sha256_hex(file.bytes)}  ${file.path}\n`
  const id = await sha256_hex(new TextEncoder().encode(listing))
  assert(app_id_pattern.test(id), 'an id is a digest')
  return id
}

// A pack: a line naming the format, the length of an index, the index (each file's path and
// length, in order), and then the files themselves, one after another.
export function app_pack_encode(files: readonly AppFile[]): Uint8Array {
  assert(files.length > 0 && files.length <= app_files_max, 'a pack holds an app')
  assert(files.every((f) => app_path(f.path)), 'a pack holds only the app')
  const index = new TextEncoder().encode(JSON.stringify(files.map((f) => [f.path, f.bytes.length])))
  assert(index.length <= index_bytes_max, 'the index is small')
  const total = magic.length + 4 + index.length + files.reduce((n, f) => n + f.bytes.length, 0)
  assert(total <= app_bytes_max, 'a pack fits where the handshake server keeps it')
  const bytes = new Uint8Array(total)
  bytes.set(magic, 0)
  new DataView(bytes.buffer).setUint32(magic.length, index.length)
  bytes.set(index, magic.length + 4)
  let at = magic.length + 4 + index.length
  for (const file of files) {
    bytes.set(file.bytes, at)
    at += file.bytes.length
  }
  assert(at === total, 'the files fill the pack')
  return bytes
}

// The files of a pack, or null for anything that is not one whole and exactly.
export function app_pack_decode(bytes: Uint8Array): AppFile[] | null {
  if (bytes.length < magic.length + 4 || bytes.length > app_bytes_max) return null
  if (!magic.every((byte, i) => bytes[i] === byte)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const index_length = view.getUint32(magic.length)
  const start = magic.length + 4 + index_length
  if (index_length > index_bytes_max || start > bytes.length) return null
  const index = index_read(bytes.subarray(magic.length + 4, start))
  if (index === null) return null

  const files: AppFile[] = []
  let at = start
  for (const [path, length] of index) {
    if (length > bytes.length - at) return null
    files.push({ path, bytes: bytes.subarray(at, at + length) })
    at += length
  }

  if (at !== bytes.length || files.length === 0) return null
  if (!files.every((f, i) => i === 0 || files[i - 1]!.path < f.path)) return null
  assert(files.length <= app_files_max, 'a pack read holds a bounded app')
  return files
}

function index_read(bytes: Uint8Array): [string, number][] | null {
  assert(bytes.length <= index_bytes_max, 'an index is read only when small')
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return null
  }
  if (!Array.isArray(value) || value.length > app_files_max) return null

  const index: [string, number][] = []
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2) return null
    const [path, length] = entry as unknown[]
    if (typeof path !== 'string' || !app_path(path)) return null
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) return null
    index.push([path, length])
  }
  return index
}

// What the handshake server says a file is, by its ending, as the board does (runtime.ts).
export const app_types: Readonly<Record<string, string>> = {
  '.css': 'text/css;charset=utf-8',
  '.html': 'text/html;charset=utf-8',
  '.ico': 'image/vnd.microsoft.icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript;charset=utf-8',
  '.json': 'application/json;charset=utf-8',
  '.map': 'application/json;charset=utf-8',
  '.mjs': 'text/javascript;charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain;charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
}

export function app_type(path: string): string {
  const dot = path.lastIndexOf('.')
  const ending = dot > path.lastIndexOf('/') ? path.slice(dot).toLowerCase() : ''
  return app_types[ending] ?? 'application/octet-stream'
}

// The built entry page as a board serves it: marked native, and fenced to the board's generation
// so a page from before a restart writes nothing after it. The Mac and the handshake server both
// make it so.
export function page_native(html: string, generation: string | null): string {
  assert(/<html[ >]/.test(html), 'the built page has a document element')
  assert(generation === null || generation_valid(generation), 'only a plain generation')
  assert(!html.includes('data-board-native'), 'a page is marked once')
  const fence = generation === null ? '' : ` data-board-generation="${generation}"`
  return html.replace(/<html(?=[ >])/, `<html data-board-native="true"${fence}`)
}

async function sha256_hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

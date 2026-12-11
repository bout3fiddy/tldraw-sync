// Files on disk are envelopes: one header line, then the payload. The header carries the
// payload's size and checksum, so a file is verified on every read and again straight after
// every write. A file is replaced atomically, so a crash leaves the old one or the new one.

import fs from 'node:fs'
import path from 'node:path'
import { assert, AssertionError } from '../shared/assert'
import { file_blob, wyhash } from '../runtime/runtime'
import { board_default_id, board_id_pattern } from '../shared/board_session'
import { picture_bytes_max, picture_hash_pattern } from '../shared/board_picture'
import { video_bytes_max, video_hash_pattern, video_head_bytes } from '../shared/chat_video'

// A board's pictures and videos are files of their own beside its named files, each named by
// the sha256 of its bytes: the name is the check, so they carry no envelope. A video is too
// large to hold whole: it is written as it arrives, under a name of its own until it is whole.
export type Disk = {
  read(name: FileName): Uint8Array | null
  write_atomic(name: FileName, bytes: Uint8Array): void
  picture_hashes(): string[]
  picture_read(hash: string): Uint8Array | null
  picture_write(hash: string, bytes: Uint8Array): void
  picture_remove(hash: string): void
  video_files(): VideoFile[]
  video_info(hash: string): (VideoFile & { head: Uint8Array }) | null
  video_blob(hash: string): Promise<Blob | null>
  video_upload(now_ms: number): Promise<VideoUpload>
  video_remove(name: string): void
}

// A kept video is named by its hash; one still arriving, or left by a crash while it did, by
// a random name ending `.part`.
export type VideoFile = { name: string; bytes: number; modified_ms: number }
export const video_part_pattern = /^[a-f0-9]{32}\.part$/
export const video_name_valid = (name: string) =>
  video_hash_pattern.test(name) || video_part_pattern.test(name)

// A video on its way to the disk. Once whole it is kept under its hash, dated `now_ms`, or
// thrown away; either ends it.
export type VideoUpload = {
  write(chunk: Uint8Array): Promise<void>
  keep(hash: string, now_ms: number): Promise<void>
  discard(): Promise<void>
}

// A board's files live in one directory: the data directory itself for the default board,
// and a directory of its own for every other board session. The registry of sessions lives
// only in the data directory. The archives are canvases saved in retired formats, kept as
// they were when the board moved on from them. `agent_canvas.archive` is the Agent canvas of a
// converted board, preserved byte for byte. The native server never opens it.
export const board_file_names = [
  'board.snapshot',
  'drawing.image',
  'drawing.frame',
  'cleaned.state',
  'ideas.state',
  'events.state',
  'takes.state',
  'asks.state',
  'interpretation.archive',
  'ideas.archive',
  'canvas.archive',
  'native.journal',
  'agent_canvas.archive',
] as const
export const file_names = [
  ...board_file_names,
  'sessions.registry',
  'wake.registry',
  'follow.state',
  'todos.state',
  'native.generation',
  'whiteboard.key',
  'takeover.key',
  'browser.pairings',
  'devices.registry',
] as const
export type FileName = (typeof file_names)[number]

export type EnvelopeKind =
  | 'board'
  | 'image'
  | 'frame'
  | 'cleaned'
  | 'registry'
  | 'events'
  | 'takes'
  | 'asks'
  | 'native'
  | 'devices'
  | 'wake'
  | 'follow'
  | 'todos'

// A saved file cannot be trusted. This is an operating error: the caller reports it and
// refuses to start, because starting empty would silently discard someone's work.
export class StorageError extends Error {}
export type Envelope = { kind: EnvelopeKind; label: string; payload: Uint8Array }
export type Decoded = { ok: true; envelope: Envelope } | { ok: false; reason: string }

const magic = 'tldraw-sync'
const version = 1

// 64 named boards, their owners, legacy ids, and a single pending deletion fit comfortably.
const registry_size_bytes_max = 128 * 1024
const header_size_bytes_max = 256
const payload_size_bytes_max = 1024 * 1024 * 1024

// 64 requests with notes, selections and replies (4 MiB), plus 64 standalone replies (2 MiB),
// plus the pictures still waiting for an agent (3 MiB: `crop_log_max`).
export const event_journal_bytes_max = 9 * 1024 * 1024

// 4,096 asks a board keeps once they have ended (board_asks_kept.ts), each about 300 bytes.
export const asks_kept_bytes_max = 2 * 1024 * 1024

const file_size_limits: Partial<Record<FileName, number>> = {
  'events.state': event_journal_bytes_max,
  'asks.state': asks_kept_bytes_max,
  'native.generation': 36,
  'browser.pairings': 8192,
  'devices.registry': 8192,
  'sessions.registry': registry_size_bytes_max,
  'wake.registry': 8192,
  'follow.state': 256 * 1024,
  'todos.state': 512 * 1024,
  'native.journal': 24 * 1024 * 1024 + header_size_bytes_max,
  'board.snapshot': payload_size_bytes_max + header_size_bytes_max,
}
const newline = 0x0a
const label_pattern = /^[0-9a-f-]{1,64}$/

export function envelope_encode(envelope: Envelope): Uint8Array {
  assert(label_pattern.test(envelope.label), 'label is a short hex token')

  const size = envelope.payload.byteLength
  assert(size <= payload_size_bytes_max, 'payload is bounded')
  const checksum = checksum_hex(envelope.payload)
  const header = `${magic} ${version} ${envelope.kind} ${envelope.label} ${size} ${checksum}\n`
  const header_bytes = new TextEncoder().encode(header)
  assert(header_bytes.byteLength <= header_size_bytes_max, 'header fits its bound')

  const bytes = new Uint8Array(header_bytes.byteLength + size)
  bytes.set(header_bytes, 0)
  bytes.set(envelope.payload, header_bytes.byteLength)
  assert(bytes[header_bytes.byteLength - 1] === newline, 'header ends its line')
  return bytes
}

// Decoding never throws: a damaged file is an operating condition, not a programmer error.
export function envelope_decode(bytes: Uint8Array, kind: EnvelopeKind): Decoded {
  const header_end = bytes.subarray(0, header_size_bytes_max).indexOf(newline)

  if (header_end < 0) return { ok: false, reason: 'header line is missing' }

  const header = new TextDecoder().decode(bytes.subarray(0, header_end))
  const fields = header.split(' ')

  if (fields.length !== 6) return { ok: false, reason: 'header has the wrong field count' }

  const [magic_found, version_found, kind_found, label, size_text, checksum] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
  ]

  if (magic_found !== magic) return { ok: false, reason: 'not a tldraw-sync file' }

  if (version_found !== String(version)) return { ok: false, reason: 'unknown file version' }

  if (kind_found !== kind) return { ok: false, reason: `expected a ${kind} file` }

  if (!label_pattern.test(label)) return { ok: false, reason: 'label is malformed' }

  if (!/^[0-9]{1,12}$/.test(size_text)) return { ok: false, reason: 'size is malformed' }

  const payload = bytes.subarray(header_end + 1)

  if (payload.byteLength !== Number(size_text)) {
    return { ok: false, reason: 'payload is truncated or padded' }
  }

  if (checksum_hex(payload) !== checksum) return { ok: false, reason: 'checksum mismatch' }

  assert(payload.byteLength <= bytes.byteLength, 'payload lies inside the file')
  assert(header_end < header_size_bytes_max, 'header fits its bound')
  return { ok: true, envelope: { kind, label, payload } }
}

function checksum_hex(payload: Uint8Array): string {
  const checksum = wyhash(payload).toString(16).padStart(16, '0')
  assert(checksum.length === 16, 'checksum is sixty-four bits of hex')
  return checksum
}

// The real disk. Writes are synchronous on purpose: a save runs to completion, so there is no
// interleaving to reason about, and it happens only after the pen has rested.
export function disk_open(directory: string): Disk {
  assert(path.isAbsolute(directory), 'data directory is an absolute path')
  fs.mkdirSync(directory, { recursive: true })
  assert(fs.statSync(directory).isDirectory(), 'the data directory exists')

  return {
    ...pictures_open(path.join(directory, pictures_directory)),
    ...videos_open(path.join(directory, videos_directory)),
    read(name) {
      assert(file_names.includes(name), 'file name is known')
      const file = path.join(directory, name)
      assert(path.dirname(file) === directory, 'files live directly in the data directory')

      if (name === 'whiteboard.key') return key_read(file)

      if (name in file_size_limits) {
        const stat = fs.lstatSync(file, { throwIfNoEntry: false })

        if (!stat) return null

        const limit = file_size_limits[name]!

        if (!stat.isFile() || stat.size > limit) {
          throw new StorageError(`Invalid ${name} file.`)
        }
      } else if (!fs.existsSync(file)) return null

      if (name !== 'events.state' && (name.endsWith('.state') || name.endsWith('.archive'))) {

        // Nine normalized canvas versions.
        const max_bytes = 32 * 1024 * 1024
        const stat = fs.statSync(file)

        if (!stat.isFile() || stat.size > max_bytes) throw new StorageError(`Invalid ${name} size.`)
      }

      return new Uint8Array(fs.readFileSync(file))
    },
    write_atomic(name, bytes) {
      assert(file_names.includes(name), 'file name is known')
      file_replace(directory, name, bytes)
    },
  }
}

function file_replace(directory: string, name: string, bytes: Uint8Array): void {
  assert(bytes.byteLength > 0, 'a file is never written empty')
  const file = path.join(directory, name)
  const file_temporary = `${file}.tmp`
  assert(path.dirname(file) === directory, 'files live directly in their directory')

  // A daemon owns this directory exclusively. Retire a partial left by a crash without
  // opening it: an old symlink must never be followed, nor can partials grow without bound.
  fs.rmSync(file_temporary, { force: true })
  const descriptor = fs.openSync(file_temporary, 'wx', 0o600)

  try {
    try {
      fs.writeFileSync(descriptor, bytes)
      fs.fsyncSync(descriptor)
    } finally {
      fs.closeSync(descriptor)
    }

    fs.renameSync(file_temporary, file)
  } finally {
    fs.rmSync(file_temporary, { force: true })
  }

  directory_sync(directory)

  // Pair assertion: the file now on disk is as long as the bytes it was given.
  assert(fs.statSync(file).size === bytes.byteLength, 'the whole file was written')
  assert(!fs.existsSync(file_temporary), 'the temporary file was renamed away')
}

// A board's pictures, in a directory of their own beside its files. The directory is made
// with the first picture, never followed if it is a link, and only names that are a sha256
// are read, listed or removed in it.
export const pictures_directory = 'pictures'
type Pictures = Pick<Disk, 'picture_hashes' | 'picture_read' | 'picture_write' | 'picture_remove'>

function pictures_open(directory: string): Pictures {
  assert(path.isAbsolute(directory), 'pictures live under the data directory')
  assert(path.basename(directory) === pictures_directory, 'pictures have their own directory')
  const present = () => {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false })

    if (stat && !stat.isDirectory()) throw new StorageError('Unsafe pictures directory.')

    return stat !== undefined
  }
  const file_of = (hash: string) => {
    assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
    return path.join(directory, hash)
  }

  return {
    picture_hashes: () =>
      present() ? fs.readdirSync(directory).filter((name) => picture_hash_pattern.test(name)) : [],
    picture_read(hash) {
      const file = file_of(hash)
      assert(path.dirname(file) === directory, 'a picture is read from its own directory')
      const stat = present() ? fs.lstatSync(file, { throwIfNoEntry: false }) : undefined

      if (!stat) return null

      if (!stat.isFile() || stat.size === 0 || stat.size > picture_bytes_max) {
        throw new StorageError('Invalid picture file.')
      }

      return new Uint8Array(fs.readFileSync(file))
    },
    picture_write(hash, bytes) {
      assert(bytes.byteLength <= picture_bytes_max, 'a picture is bounded')
      assert(bytes.byteLength > 0, 'a picture has bytes')

      if (!present()) fs.mkdirSync(directory, { mode: 0o700 })

      file_replace(directory, path.basename(file_of(hash)), bytes)
    },
    picture_remove(hash) {
      const file = file_of(hash)
      assert(path.dirname(file) === directory, 'a picture is removed from its own directory')

      if (!present()) return

      fs.rmSync(file, { force: true })
      fs.rmSync(`${file}.tmp`, { force: true })
      directory_sync(directory)
      assert(!fs.existsSync(file), 'the picture is gone')
    },
  }
}

// A board's videos, in a directory of their own beside its pictures, made with the first and
// never followed if it is a link. Only names that are a sha256, or a partial's, are read,
// listed or removed in it. A video arrives in chunks: each is written as it comes, without
// holding up the board's other work, and the file is synced before it is renamed into place.
export const videos_directory = 'videos'
type Videos = Pick<
  Disk,
  'video_files' | 'video_info' | 'video_blob' | 'video_upload' | 'video_remove'
>

function videos_open(directory: string): Videos {
  assert(path.isAbsolute(directory), 'videos live under the data directory')
  assert(path.basename(directory) === videos_directory, 'videos have their own directory')
  const present = () => {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false })

    if (stat && !stat.isDirectory()) throw new StorageError('Unsafe videos directory.')

    return stat !== undefined
  }
  const file_of = (name: string) => {
    assert(video_name_valid(name), 'a video is named by its sha256, or as a partial')
    return path.join(directory, name)
  }

  // Anything but a plain file of a video's size is not one the board wrote: it is left alone.
  const stat_of = (name: string): VideoFile | null => {
    const stat = present() ? fs.lstatSync(file_of(name), { throwIfNoEntry: false }) : undefined

    if (!stat?.isFile() || stat.size > video_bytes_max) return null

    return { name, bytes: stat.size, modified_ms: stat.mtimeMs }
  }

  return {
    video_files: () =>
      present()
        ? fs.readdirSync(directory).filter(video_name_valid).flatMap((name) => stat_of(name) ?? [])
        : [],
    video_info(hash) {
      assert(video_hash_pattern.test(hash), 'only a kept video is read')
      const file = stat_of(hash)

      if (file === null) return null

      const head = file_head(file_of(hash))
      assert(head.length <= file.bytes, 'the first bytes are of this file')
      return { ...file, head }
    },
    async video_blob(hash) {
      assert(video_hash_pattern.test(hash), 'only a kept video is served')
      const file = stat_of(hash)
      const blob = file === null ? null : await file_blob(file_of(hash))
      assert(blob === null || blob.size === file!.bytes, 'a video is served from its own file')
      return blob
    },
    async video_upload() {
      if (!present()) fs.mkdirSync(directory, { mode: 0o700 })

      const random = crypto.getRandomValues(new Uint8Array(16))
      const name = `${Buffer.from(random).toString('hex')}.part`
      assert(video_part_pattern.test(name), 'a video arrives under a partial name')
      const handle = await fs.promises.open(file_of(name), 'wx', 0o600)
      assert(present(), 'a video arrives into the videos directory')
      return video_upload_open(directory, name, handle)
    },
    video_remove(name) {
      const file = file_of(name)
      assert(path.dirname(file) === directory, 'a video is removed from its own directory')

      if (stat_of(name) === null) return

      fs.rmSync(file, { force: true })
      assert(!fs.existsSync(file), 'the video is gone')
    },
  }
}

// The first bytes of a file, which name its container. Never through a link.
function file_head(file: string): Uint8Array {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW
  const descriptor = fs.openSync(file, flags)

  try {
    const head = new Uint8Array(video_head_bytes)
    const read = fs.readSync(descriptor, head, 0, head.length, 0)
    assert(read <= head.length, 'no more is read than asked for')
    return head.subarray(0, read)
  } finally {
    fs.closeSync(descriptor)
  }
}

function video_upload_open(
  directory: string,
  name: string,
  handle: fs.promises.FileHandle,
): VideoUpload {
  assert(video_part_pattern.test(name), 'a video arrives under a partial name')
  const part = path.join(directory, name)
  assert(path.dirname(part) === directory, 'a partial lies in the videos directory')
  let open = true
  let size_bytes = 0
  const close = async () => {
    if (!open) return

    open = false
    await handle.close()
  }

  return {
    async write(chunk) {
      assert(open, 'a video is written only while it arrives')
      size_bytes += chunk.byteLength
      assert(size_bytes <= video_bytes_max, 'the caller stops a video past its bound')

      for (let at = 0; at < chunk.byteLength; ) {
        at += (await handle.write(chunk, at)).bytesWritten
      }
    },
    async keep(hash, now_ms) {
      assert(open && video_hash_pattern.test(hash), 'a whole video is kept under its hash')
      await handle.sync()
      await close()
      await fs.promises.utimes(part, now_ms / 1000, now_ms / 1000)
      await fs.promises.rename(part, path.join(directory, hash))
      directory_sync(directory)
      assert(!open, 'a kept video is closed')
    },
    async discard() {
      await close()
      await fs.promises.rm(part, { force: true })
      assert(!open, 'a discarded video is closed')
      assert(!fs.existsSync(part), 'a discarded partial is gone')
    },
  }
}

// Only registered board files under real session directories are ours. Never recurse or
// follow a directory symlink, and leave unrelated contents in place. The daemon exclusively
// owns the storage tree. A crash may leave any prefix of the unlinks already completed.
export function session_storage(root: string) {
  assert(path.isAbsolute(root), 'session storage has an absolute root')
  const parent = path.join(root, 'sessions')
  const location = (id: string) => {
    assert(board_id_pattern.test(id) && id !== board_default_id, 'a separate session id')

    for (const directory of [parent, path.join(parent, id)]) {
      const stat = fs.lstatSync(directory, { throwIfNoEntry: false })

      if (stat && !stat.isDirectory()) throw new StorageError('Unsafe board directory.')
    }

    return path.join(parent, id)
  }

  return {
    root_unused: () =>
      [
        'sessions',
        pictures_directory,
        videos_directory,
        'whiteboard.key',
        'takeover.key',
        'bindings',
        'sessions.registry.tmp',
        'wake.registry',
        'wake.registry.tmp',
        'follow.state',
        'follow.state.tmp',
        'todos.state',
        'todos.state.tmp',
        'browser.pairings',
        'browser.pairings.tmp',
        'devices.registry',
        'devices.registry.tmp',
        ...board_file_names,
        ...board_file_names.map((name) => `${name}.tmp`),
      ].every((name) => !fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })),
    disk_board: (id: string) => disk_open(location(id)),
    disk_exists: (id: string) => fs.existsSync(location(id)),
    disk_remove(id: string) {

      // The original board shares its directory with registry, keys, and unrelated files.
      // Unlink only the known board files. Never remove or enumerate the root directory.
      try {
        if (id === board_default_id) return board_files_unlink(root)

        const directory = location(id)
        assert(path.dirname(directory) === parent, 'cleanup stays in the session namespace')

        if (fs.existsSync(directory)) session_files_remove(directory)

        if (fs.existsSync(parent)) directory_sync(parent)
      } catch (error) {
        if (error instanceof AssertionError || error instanceof StorageError) throw error

        throw new StorageError('Cannot finish deleted board cleanup. Check session storage.')
      }
    },
  }
}

function session_files_remove(directory: string): void {
  board_files_unlink(directory)

  try {
    fs.rmdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
  }
}

function board_files_unlink(directory: string): void {
  pictures_unlink(path.join(directory, pictures_directory))
  videos_unlink(path.join(directory, videos_directory))

  for (const name of board_file_names) {
    for (const suffix of ['', '.tmp']) {
      const file = path.join(directory, name + suffix)
      assert(path.dirname(file) === directory, 'only direct board files are removed')

      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) {
        fs.rmSync(file, { force: true })
      }
    }
  }

  directory_sync(directory)
}

// A deleted board's pictures go with it. Only files named as pictures are removed, and the
// directory only once it is empty: anything else left there is not ours to delete.
function pictures_unlink(directory: string): void {
  assert(path.basename(directory) === pictures_directory, 'only a pictures directory is emptied')
  assert(path.isAbsolute(directory), 'the directory is named in full')
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false })

  if (!stat) return

  if (!stat.isDirectory()) throw new StorageError('Unsafe pictures directory.')

  for (const name of fs.readdirSync(directory)) {
    const hash = name.endsWith('.tmp') ? name.slice(0, -'.tmp'.length) : name

    if (picture_hash_pattern.test(hash)) fs.rmSync(path.join(directory, name), { force: true })
  }

  try {
    fs.rmdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
  }
}

// A deleted board's videos go with it, and any still arriving: as its pictures do, only files
// named as videos are removed, and the directory only once it is empty.
function videos_unlink(directory: string): void {
  assert(path.basename(directory) === videos_directory, 'only a videos directory is emptied')
  assert(path.isAbsolute(directory), 'the directory is named in full')
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false })

  if (!stat) return

  if (!stat.isDirectory()) throw new StorageError('Unsafe videos directory.')

  for (const name of fs.readdirSync(directory)) {
    if (video_name_valid(name)) fs.rmSync(path.join(directory, name), { force: true })
  }

  try {
    fs.rmdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
  }
}

// Never issue credentials from a public, linked or oversized key file, even if its contents
// happen to look like a valid key. Check the open descriptor, not a path checked before open.
function key_read(file: string): Uint8Array | null {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let fd: number

  try {
    fd = fs.openSync(file, flags)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null

    throw new StorageError('Cannot open the private whiteboard key.')
  }

  try {
    const stat = fs.fstatSync(fd)

    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== 64 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o777) !== 0o600
    )
      throw new StorageError('Unsafe whiteboard key file.')

    const bytes = new Uint8Array(64)

    if (fs.readSync(fd, bytes) !== bytes.length) {
      throw new StorageError('Incomplete whiteboard key.')
    }

    assert(bytes.byteLength === 64, 'a whole key is 64 characters')
    return bytes
  } finally {
    fs.closeSync(fd)
  }
}

// Without this, the rename itself may not survive a power cut.
function directory_sync(directory: string): void {
  assert(fs.statSync(directory).isDirectory(), 'the data directory is a directory')
  const descriptor = fs.openSync(directory, 'r')

  try {
    fs.fsyncSync(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
}

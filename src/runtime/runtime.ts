// What differs between Bun and Node, in one place. tldraw-sync runs on either: Node where the
// person has it, else Bun. Only this folder asks which; everywhere else uses what both run,
// mostly Node's own modules, which Bun implements too.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parse as toml_read } from 'smol-toml'
import { assert } from '../shared/assert'
import { wyhash as wyhash_portable } from './wyhash'

type BunHere = {
  readonly version: string
  readonly hash: { wyhash(bytes: Uint8Array): bigint | number }
  file(path: string): Blob
}

const bun = (globalThis as { Bun?: BunHere }).Bun

export const runtime: 'bun' | 'node' = bun === undefined ? 'node' : 'bun'
export const runtime_version = bun?.version ?? process.versions.node

export function sleep(ms: number): Promise<void> {
  assert(Number.isFinite(ms) && ms >= 0, 'a wait is a time')
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// The program's path as the shell would run it, or null: a name is looked for on PATH, a path
// is taken as it is. Either must be an executable file.
export function which(program: string, search = process.env.PATH ?? ''): string | null {
  assert(program.length > 0, 'a program has a name')
  const candidates = program.includes('/')
    ? [path.resolve(program)]
    : search.split(path.delimiter).filter(Boolean).map((folder) => path.join(folder, program))

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      // Not here, or not runnable.
    }
  }
  return null
}

// A program run to its end, with what it printed.
export function run_sync(
  command: readonly string[],
  options: { cwd?: string; timeout_ms?: number } = {},
): { exit_code: number | null; stdout: string; stderr: string } {
  assert(command.length > 0 && command[0]!.length > 0, 'a command names its program')
  const result = spawnSync(command[0]!, command.slice(1), {
    cwd: options.cwd,
    timeout: options.timeout_ms,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return { exit_code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

// A UUIDv7: the time in its first twelve digits, then random. Keys agents send carry one, and
// the board reads their age from it.
export function uuid_v7(now_ms = Date.now()): string {
  assert(Number.isInteger(now_ms) && now_ms >= 0 && now_ms < 2 ** 48, 'a time in 48 bits')
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  for (let at = 0; at < 6; at++) bytes[at] = Math.floor(now_ms / 2 ** (8 * (5 - at))) % 256
  bytes[6] = (bytes[6]! & 0x0f) | 0x70
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Buffer.from(bytes).toString('hex')
  const parts = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20)]
  return [...parts, hex.slice(20)].join('-')
}

export function toml_parse(text: string): Record<string, unknown> {
  return toml_read(text) as Record<string, unknown>
}

// The checksum every saved board carries: Bun's own where it runs, the same bits otherwise.
export function wyhash(bytes: Uint8Array): bigint {
  return bun === undefined ? wyhash_portable(bytes) : BigInt(bun.hash.wyhash(bytes))
}

// A file to be sent as it is read, never held whole.
export async function file_blob(file: string): Promise<Blob> {
  assert(path.isAbsolute(file), 'a file is named by its whole path')
  return bun === undefined ? fs.openAsBlob(file) : bun.file(file)
}

// The parent this process has now, not when it began: Bun's process.ppid keeps the first, so on
// a Mac Bun asks the system itself. Linux reads it from /proc on either runtime.
export function parent_reader(): { read: () => number; close: () => void } | null {
  if (bun === undefined && process.platform !== 'linux') {
    return { read: () => process.ppid, close: () => {} }
  }

  if (bun !== undefined && process.platform === 'darwin') {
    // Asked for by a name the bundle for Node does not follow, as only Bun has it.
    const ffi_name = 'bun:ffi'
    const ffi = createRequire(import.meta.url)(ffi_name) as typeof import('bun:ffi')
    const libc = ffi.dlopen('/usr/lib/libSystem.B.dylib', {
      getppid: { args: [], returns: 'i32' },
    })
    return { read: () => libc.symbols.getppid(), close: () => libc.close() }
  }

  return null
}

// The type of a file the page is built of, by its ending, as Bun names them.
const types: Readonly<Record<string, string>> = {
  '.br': 'application/octet-stream',
  '.css': 'text/css;charset=utf-8',
  '.gz': 'application/gzip',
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

export function file_type(file: string): string {
  return types[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

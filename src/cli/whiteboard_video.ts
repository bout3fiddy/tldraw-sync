// Save the video a delivered request carries. The board hands over the file as the person's
// device sent it; seeing what is in it, such as frames cut with ffmpeg, is the agent's own work.
// A video may be hundreds of megabytes, so it goes to the file as it arrives, never held whole,
// and the file is kept only if it is the whole video its hash names.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { board_query } from '../shared/board_session'
import {
  video_bytes_max,
  video_hash_pattern,
  video_route,
  video_types,
} from '../shared/chat_video'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import type { Options } from './commands'
import { failure, success } from './output'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'

// The board is on this machine: even a video at its largest arrives in seconds.
const video_fetch_ms_max = 120_000

export async function download_video(binding: Binding, options: Options) {
  const id = options.event
  const refuse = (message: string) =>
    failure('video_unavailable', message, {
      action: 'fix_usage',
      command: 'tldraw-sync whiteboard-video --help',
    })

  if (!id || !/^[a-f0-9-]{36}$/.test(id) || !options.out) {
    return refuse('Supply the delivered event id and a new output file.')
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const file = path.resolve(options.out)
  const saved = await video_save(binding, port, id, file)

  if (saved === null) return refuse('No active video for this binding and event, or not whole.')

  return success('video_saved', `Saved the video to ${file}.`, file, {
    session: binding.session,
    event: id,
    path: file,
    ...saved,
  })
}

// The video of a delivered, unfinished request, written to a new file whole and as its hash
// says, or no file at all.
async function video_save(binding: Binding, port: number, id: string, file: string) {
  const route = `${whiteboard_path}${video_route}?${board_query(binding.session)}&event=${id}`
  let reply: Response

  try {
    reply = await fetch(`http://127.0.0.1:${port}${route}`, {
      headers: binding_headers(binding),
      redirect: 'error',
      signal: AbortSignal.timeout(video_fetch_ms_max),
    })
  } catch {
    return null
  }

  const bytes = Number(reply.headers.get('content-length'))
  const type = reply.headers.get('content-type') ?? ''
  const sha256 = reply.headers.get('x-video-sha256') ?? ''

  if (
    !reply.ok ||
    reply.body === null ||
    !video_types.some((known) => known === type) ||
    reply.headers.has('content-encoding') ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    bytes > video_bytes_max ||
    !video_hash_pattern.test(sha256)
  ) {
    await reply.body?.cancel()
    return null
  }

  const whole = await video_write(reply.body, file, bytes, sha256)
  return whole ? { type, bytes, sha256 } : null
}

// Never over an existing file. One that is not the whole video named is removed again.
async function video_write(
  body: ReadableStream<Uint8Array>,
  file: string,
  bytes: number,
  sha256: string,
): Promise<boolean> {
  const handle = await fs.promises.open(file, 'wx', 0o600).catch(async (error: unknown) => {
    await body.cancel()
    throw error
  })
  const hash = createHash('sha256')
  const reader = body.getReader()
  let written = 0

  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      written += chunk.value.byteLength

      if (written > bytes) {
        await reader.cancel()
        break
      }

      hash.update(chunk.value)

      for (let at = 0; at < chunk.value.byteLength; ) {
        at += (await handle.write(chunk.value, at)).bytesWritten
      }
    }
  } catch {
    written = -1
  } finally {
    await handle.close()
  }

  const whole = written === bytes && hash.digest('hex') === sha256

  if (!whole) await fs.promises.rm(file, { force: true })

  return whole
}

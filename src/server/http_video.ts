// A video sent from a page on the board, ahead of the message that names it. It comes as the
// file itself, not wrapped in JSON, so the page can show how far it has gone. It is written to
// the board's disk as it arrives and hashed on the way; only a whole video in a known container
// is kept, under its hash. The page is told that hash, and its message names it.

import { createHash } from 'node:crypto'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  video_bytes_max,
  video_container,
  video_head_bytes,
  type VideoKept,
  type VideoType,
} from '../shared/chat_video'
import type { BoardRegistry } from './board_registry'
import { video_admit } from './board_videos'
import { body_discard, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'
import type { VideoUpload } from './storage'

const megabytes = video_bytes_max / (1024 * 1024)

type Received = { kind: 'whole'; video: VideoKept } | { kind: 'not_video' | 'broken' }

export async function video_put_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
): Promise<Response> {
  assert(request.method === 'POST', 'a video is sent by a POST')
  assert(board_id_pattern.test(session), 'a video is sent to one board')
  const declared = Number(request.headers.get('content-length') ?? 'NaN')
  const refusal = video_put_refusal(request, declared)

  if (refusal !== null) {
    await body_discard(request)
    return refusal
  }

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') {
    await body_discard(request, declared)
    return lookup_error(lookup)
  }

  const release = video_admit(session, lookup.board.videos, declared)

  if (typeof release === 'string') {
    await body_discard(request, declared)
    return release === 'busy' ? video_busy() : video_full()
  }

  try {
    const upload = await lookup.board.videos.upload()
    const arrival = { request, registry, session, current, upload, declared }
    return await video_arrive(arrival)
  } finally {
    release()
  }
}

// Refused before a byte is read: a body that is not a video's, or not one of a size it may be.
function video_put_refusal(request: Request, declared: number): Response | null {
  const type = request.headers.get('content-type') ?? ''
  assert(video_bytes_max > video_head_bytes, 'a video is longer than its first bytes')

  if (!type.startsWith('video/')) return json_error(415, 'not_video', 'Send a video file.')

  if (!Number.isSafeInteger(declared) || declared <= 0) {
    return json_error(411, 'length_required', 'Send Content-Length.')
  }

  if (declared > video_bytes_max) {
    return json_error(413, 'video_too_large', `A video is up to ${megabytes} MB.`)
  }

  return null
}

type Arrival = {
  request: Request
  registry: BoardRegistry
  session: string
  current: () => boolean
  upload: VideoUpload
  declared: number
}

// The video arrives into its partial, and is kept only whole, in a known container, and while
// the board is still linked; otherwise its partial goes.
async function video_arrive(arrival: Arrival): Promise<Response> {
  const { request, registry, session, current, upload, declared } = arrival
  assert(request.body !== null, 'a video with a length has a body')
  assert(declared <= video_bytes_max, 'room was given for a bounded video')
  let kept = false

  try {
    const received = await video_receive(request.body, upload, declared)

    if (received.kind !== 'whole') return received.kind === 'not_video' ? not_video() : broken()

    if (!current()) return json_error(403, 'not_linked', 'Board assignment changed.')

    // Looked up after the body has arrived: the board may have been set aside meanwhile.
    const lookup = registry.board(session)

    if (lookup.kind !== 'board') return lookup_error(lookup)

    await lookup.board.videos.keep(upload, received.video.sha256)
    kept = true
    assert(lookup.board.videos.kept(received.video), 'the board holds what it says it kept')
    return json_no_store({ status: 'success', code: 'video_kept', session, video: received.video })
  } finally {
    if (!kept) await upload.discard()
  }
}

// Reads the body to its end, writing it as it comes. A body whose first bytes are not a video's
// is read to its end too, written nowhere, so the page that sent it reads why it was refused.
async function video_receive(
  body: ReadableStream<Uint8Array>,
  upload: VideoUpload,
  declared: number,
): Promise<Received> {
  assert(Number.isSafeInteger(declared) && declared > 0, 'a video arrives with its length')
  const hash = createHash('sha256')
  const reader = body.getReader()
  let head = new Uint8Array(0)
  let type: VideoType | null = null
  let bytes = 0

  try {
    for (;;) {
      const chunk = await reader.read()

      if (chunk.done) break

      bytes += chunk.value.byteLength

      if (bytes > declared) {
        await reader.cancel()
        return { kind: 'broken' }
      }

      if (head.length < video_head_bytes) {
        head = new Uint8Array([...head, ...chunk.value.subarray(0, video_head_bytes)])
        type = head.length < video_head_bytes ? null : video_container(head)
      }

      if (head.length >= video_head_bytes && type === null) continue

      hash.update(chunk.value)
      await upload.write(chunk.value)
    }
  } catch {
    // The sender went away mid-video. Nobody is left to hear why it was not kept.
    return { kind: 'broken' }
  }

  if (type === null) return { kind: 'not_video' }

  if (bytes !== declared) return { kind: 'broken' }

  const video = { type, bytes, sha256: hash.digest('hex') }
  assert(video.bytes <= video_bytes_max, 'a kept video is within its bound')
  return { kind: 'whole', video }
}

const not_video = () =>
  json_error(415, 'not_video', 'This is not a video the board can keep: MP4, MOV or WebM.')

const broken = () =>
  json_error(400, 'video_broken', 'The video did not arrive whole. Send it again.')

const video_busy = () =>
  json_error(429, 'video_busy', 'Other videos are arriving. Send this one again in a moment.')

const video_full = () =>
  json_error(
    507,
    'videos_full',
    'This board holds as much video as it can. Send the video waiting, or wait for an answer.',
  )

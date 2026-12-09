// Hand the board a video to show on the canvas: the file is sent as it is, read from the disk
// as it goes, and the board keeps it under its hash; then the board puts its record on the
// canvas, sized as the file says. What comes back names it, with a video shape of it at its
// own size for the edit that places it.

import fs from 'node:fs'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { canvas_video_playable, canvas_video_route } from '../shared/canvas_video'
import {
  video_bytes_max,
  video_container,
  video_head_bytes,
  video_kept_valid,
  video_route,
  type VideoType,
} from '../shared/chat_video'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request, type ApiAnswer } from './board_client'
import { native_picture, refusal } from './native_commands'
import type { Options } from './commands'
import { failure, success, type Outcome } from './output'
import { binding_headers } from './whiteboard_scope'

const picture_help = 'tldraw-sync whiteboard-picture --help'

// A video goes to the canvas as a picture does, and plays there when touched.
export async function native_picture_or_video(port: number, binding: Binding, options: Options) {
  const file = options.file
  const type = file ? video_file_type(file) : null

  if (file === null || type === null) return native_picture(port, binding, options)

  assert(file.length > 0, 'a video is named by its file')
  return native_video(port, binding, file, type)
}

// The container a file's first bytes name, when it is a video; null for anything else.
function video_file_type(file: string): VideoType | null {
  let descriptor: number

  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0))
  } catch {
    return null
  }

  try {
    if (!fs.fstatSync(descriptor).isFile()) return null

    const head = new Uint8Array(video_head_bytes)
    const read = fs.readSync(descriptor, head, 0, head.length, 0)
    return video_container(head.subarray(0, read))
  } finally {
    fs.closeSync(descriptor)
  }
}

async function native_video(
  port: number,
  binding: Binding,
  file: string,
  type: VideoType,
): Promise<Outcome> {
  assert(file.length > 0, 'a video is named by its file')
  const bytes = fs.statSync(file).size

  if (!canvas_video_playable(type)) {
    return usage('The canvas plays MP4 and MOV videos. Convert a WebM to MP4 first.')
  }

  if (bytes > video_bytes_max) return usage(`Keep the video to ${video_bytes_max} bytes.`)

  const query = board_query(binding.session)
  const sent = await video_send(port, binding, file, type, bytes)

  if (sent.kind !== 'answer' || sent.status !== 200) return refusal(sent, picture_help)

  const video = sent.body.video

  if (!video_kept_valid(video) || video.bytes !== bytes || video.type !== type) {
    return unexpected()
  }

  const route = `${whiteboard_path}${canvas_video_route}?${query}`
  const body = JSON.stringify({ video })
  const answer = await api_request(port, route, body, binding_headers(binding))

  if (answer.kind !== 'answer' || answer.status !== 200) return refusal(answer, picture_help)

  const { session, sha256, asset_id, width, height } = answer.body
  const sized = [width, height].every((side) => Number.isInteger(side) && Number(side) >= 1)

  if (session !== binding.session || sha256 !== video.sha256 || !sized) return unexpected()

  assert(asset_id === `asset:${video.sha256}`, 'a shown video is named by its hash')
  const shape = video_shape(String(asset_id), Number(width), Number(height))
  const data = { session, hash: sha256, asset_id, width, height, bytes, type, shape }
  const human = `Kept a ${String(width)} by ${String(height)} video as ${String(asset_id)}.`
  return success('video_kept', human, String(asset_id), data)
}

// The file goes as it is, read as it is sent, never held whole.
async function video_send(
  port: number,
  binding: Binding,
  file: string,
  type: VideoType,
  bytes: number,
): Promise<ApiAnswer> {
  assert(bytes > 0 && bytes <= video_bytes_max, 'a video sent is bounded')
  const route = `${whiteboard_path}${video_route}?${board_query(binding.session)}`
  let response: Response

  try {
    response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: {
        ...binding_headers(binding),
        'content-type': type,
        'content-length': String(bytes),
      },
      redirect: 'error',
      body: Bun.file(file),
    })
  } catch {
    return { kind: 'unreachable' }
  }

  const parsed = (await response.json().catch(() => null)) as unknown
  const object = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
  const body = object ? (parsed as Record<string, unknown>) : {}
  return { kind: 'answer', status: response.status, body }
}

// A video shape of a video at its own size, for the adds of an edit. It shows its first
// picture, and plays when the person touches it.
function video_shape(asset_id: string, width: number, height: number) {
  assert(asset_id.startsWith('asset:'), 'the shape names a kept video')
  assert(width >= 1 && height >= 1, 'a video has a size')
  return {
    id: 'shape:new-video',
    typeName: 'shape',
    type: 'video',
    parentId: 'page:page',
    index: 'a1',
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      assetId: asset_id,
      w: width,
      h: height,
      time: 0,
      playing: false,
      autoplay: false,
      url: '',
      altText: '',
    },
  }
}

function usage(message: string): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: picture_help })
}

function unexpected(): Outcome {
  return failure('invalid_response', 'Unexpected response from the board.', {
    action: 'ask_human',
    message: 'Upgrade the Mac board and the CLI together.',
  })
}

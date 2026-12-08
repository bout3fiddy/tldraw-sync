// The videos one board keeps: files named by the sha256 of their bytes, sent ahead of the
// messages that name them. A video stays while an open request names it, and goes when the
// last such request ends (`BoardEvents`). One that no open request names goes a day after it
// came: it was sent ahead of a message that never went. So does anything left half arrived by
// a crash. A board keeps a bounded amount in all, counting what is still arriving.

import { assert } from '../shared/assert'
import {
  video_container,
  video_unsent_ms_max,
  video_uploads_max,
  videos_bytes_max,
  type VideoKept,
} from '../shared/chat_video'
import type { Time } from '../shared/time'
import { video_part_pattern, type Disk, type VideoUpload } from './storage'

export class BoardVideos {
  constructor(
    private readonly disk: Disk,
    private readonly time: Time,

    // The videos the board's open requests name, by hash.
    private readonly named: () => ReadonlySet<string>,
  ) {}

  // Lets go of what has waited past its day with no open request naming it. Returns how many.
  sweep(): number {
    const now_ms = this.time.now_ms()
    const named = this.named()
    let removed = 0

    for (const file of this.disk.video_files()) {
      if (named.has(file.name) || now_ms - file.modified_ms < video_unsent_ms_max) continue

      this.disk.video_remove(file.name)
      removed += 1
    }

    assert(removed >= 0, 'a sweep never adds a video')
    assert(Number.isSafeInteger(now_ms), 'a sweep happens at a time')
    return removed
  }

  // What the board holds of whole videos, in bytes. What is arriving is counted apart.
  bytes_kept(): number {
    const kept = this.disk.video_files().filter((file) => !video_part_pattern.test(file.name))
    const bytes = kept.reduce((total, file) => total + file.bytes, 0)
    assert(Number.isSafeInteger(bytes) && bytes >= 0, 'kept videos are counted in whole bytes')
    assert(kept.length <= bytes, 'a kept video has bytes')
    return bytes
  }

  // Whether the board holds this video whole: its file, of its size, in the container named.
  kept(video: VideoKept): boolean {
    assert(video.bytes > 0, 'a video has bytes')
    const file = this.disk.video_info(video.sha256)
    const same = file !== null && file.bytes === video.bytes
    assert(file === null || file.name === video.sha256, 'a video answers to its own name')
    return same && video_container(file.head) === video.type
  }

  // The bytes of a video the board holds whole, to be read as they are sent.
  async blob(video: VideoKept): Promise<Blob | null> {
    assert(video.bytes > 0, 'a video has bytes')
    const file = this.disk.video_info(video.sha256)

    if (file === null || file.bytes !== video.bytes) return null

    const blob = await this.disk.video_blob(video.sha256)
    assert(blob === null || blob.size === video.bytes, 'the bytes served are the bytes kept')
    return blob
  }

  // A new partial for a video that has been given room (`video_admit`).
  upload(): Promise<VideoUpload> {
    assert(arriving_count > 0, 'a video arrives only once it has room')
    assert(arriving_count <= video_uploads_max, 'uploads are bounded')
    return this.disk.video_upload(this.time.now_ms())
  }

  // A whole video is kept under its hash, dated now, and the board then lets go of anything
  // that has waited past its day.
  async keep(upload: VideoUpload, sha256: string): Promise<void> {
    assert(/^[a-f0-9]{64}$/.test(sha256), 'a video is kept under its sha256')
    await upload.keep(sha256, this.time.now_ms())
    this.sweep()
    assert(this.disk.video_info(sha256) !== null, 'a kept video stays at least until swept')
  }
}

// The videos arriving now, across every board, with the room each board has promised them.
// Held in memory: a restart ends every upload, and what it left is swept.
const arriving = new Map<string, number>()
let arriving_count = 0

// Room for a video of these bytes on this board, to be given back when it has arrived or
// failed to; or why there is none. A full board first lets go of what has waited its day.
export function video_admit(
  session: string,
  videos: BoardVideos,
  bytes: number,
): 'busy' | 'full' | (() => void) {
  assert(Number.isSafeInteger(bytes) && bytes > 0, 'a video arriving has a size')
  assert(arriving_count <= video_uploads_max, 'uploads are bounded')

  if (arriving_count === video_uploads_max) return 'busy'

  const promised = arriving.get(session) ?? 0
  const room = () => videos.bytes_kept() + promised + bytes <= videos_bytes_max

  if (!room() && (videos.sweep() === 0 || !room())) return 'full'

  arriving_count += 1
  arriving.set(session, promised + bytes)
  let released = false
  return () => {
    assert(!released, 'room is given back once')
    released = true
    arriving_count -= 1
    const left = (arriving.get(session) ?? 0) - bytes

    if (left > 0) arriving.set(session, left)
    else arriving.delete(session)
  }
}

// A disk that can fail at the worst moment. Because the real disk replaces files atomically,
// a crash during a write has exactly two outcomes: the old file or the new one. The simulator
// picks "the old one" by throwing before anything is stored, which models the process dying
// between writing the temporary file and renaming it.

import { assert } from '../shared/assert'
import { picture_hash_pattern } from '../shared/board_picture'
import {
  board_file_names,
  file_names,
  video_name_valid,
  type Disk,
  type FileName,
  type VideoFile,
  type VideoUpload,
} from '../server/storage'
import { video_hash_pattern, video_head_bytes } from '../shared/chat_video'

type Video = { chunks: Uint8Array[]; bytes: number; modified_ms: number }

export class SimulatedCrash extends Error {}

export class SimulatedDisk implements Disk {
  private readonly files = new Map<FileName, Uint8Array>()
  private readonly pictures = new Map<string, Uint8Array>()
  private readonly videos = new Map<string, Video>()
  private uploads_count = 0
  write_fault_armed = false

  // When set, a faulted write is the process dying, not one failed call: nothing can be read
  // or written until `revive`. Code that catches the failed write and carries on, as the
  // native scene does to recover in place, would otherwise outlive its own crash.
  dies_on_fault = false
  dead = false
  on_write: (name: FileName, bytes: Uint8Array) => void = () => undefined

  // The process starts again on the same disk.
  revive(): void {
    this.dead = false
    this.write_fault_armed = false
  }

  remove_board_files(): void {
    for (const name of board_file_names) this.files.delete(name)

    this.pictures.clear()
    this.videos.clear()
  }

  // Pictures fail as files do: a write that faults stores nothing.
  picture_hashes(): string[] {
    if (this.dead) throw new SimulatedCrash()

    return [...this.pictures.keys()]
  }

  picture_read(hash: string): Uint8Array | null {
    assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
    if (this.dead) throw new SimulatedCrash()

    return this.pictures.get(hash)?.slice() ?? null
  }

  picture_write(hash: string, bytes: Uint8Array): void {
    assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
    if (this.dead) throw new SimulatedCrash()

    if (this.write_fault_armed) {
      this.write_fault_armed = false
      this.dead = this.dies_on_fault
      throw new SimulatedCrash()
    }
    this.pictures.set(hash, bytes.slice())
  }

  picture_remove(hash: string): void {
    assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
    if (this.dead) throw new SimulatedCrash()

    this.pictures.delete(hash)
  }

  // Videos are kept in memory, whole once kept. Nothing simulated sends one: tests do.
  video_files(): VideoFile[] {
    if (this.dead) throw new SimulatedCrash()

    return [...this.videos].map(([name, { bytes, modified_ms }]) => ({ name, bytes, modified_ms }))
  }

  video_info(hash: string) {
    assert(video_hash_pattern.test(hash), 'a video is named by its sha256')
    const video = this.videos.get(hash)

    if (video === undefined) return null

    const first = Buffer.concat(video.chunks.slice(0, video_head_bytes))
    const head = new Uint8Array(first.subarray(0, video_head_bytes))
    return { name: hash, bytes: video.bytes, modified_ms: video.modified_ms, head }
  }

  async video_blob(hash: string): Promise<Blob | null> {
    assert(video_hash_pattern.test(hash), 'a video is named by its sha256')
    const video = this.videos.get(hash)
    return video === undefined ? null : new Blob(video.chunks as BlobPart[])
  }

  async video_upload(now_ms: number): Promise<VideoUpload> {
    if (this.dead) throw new SimulatedCrash()

    // Counted, not drawn at random, so that a run names its partials the same way each time.
    this.uploads_count += 1
    const name = `${this.uploads_count.toString(16).padStart(32, '0')}.part`
    const video: Video = { chunks: [], bytes: 0, modified_ms: now_ms }
    this.videos.set(name, video)
    return {
      write: async (chunk) => {
        video.chunks.push(chunk.slice())
        video.bytes += chunk.byteLength
      },
      keep: async (hash, kept_ms) => {
        assert(this.videos.delete(name), 'a partial is kept once')
        this.videos.set(hash, { ...video, modified_ms: kept_ms })
      },
      discard: async () => void this.videos.delete(name),
    }
  }

  video_remove(name: string): void {
    assert(video_name_valid(name), 'a video is named by its sha256, or as a partial')
    if (this.dead) throw new SimulatedCrash()

    this.videos.delete(name)
  }

  read(name: FileName): Uint8Array | null {
    assert(file_names.includes(name), 'file name is known')
    if (this.dead) throw new SimulatedCrash()

    const bytes = this.files.get(name)
    // A copy, so that no caller can change what is "on disk" by accident.
    return bytes === undefined ? null : bytes.slice()
  }

  write_atomic(name: FileName, bytes: Uint8Array): void {
    assert(file_names.includes(name), 'file name is known')
    if (this.dead) throw new SimulatedCrash()

    if (this.write_fault_armed) {
      this.write_fault_armed = false
      this.dead = this.dies_on_fault
      throw new SimulatedCrash()
    }
    this.files.set(name, bytes.slice())
    this.on_write(name, bytes)
  }
}

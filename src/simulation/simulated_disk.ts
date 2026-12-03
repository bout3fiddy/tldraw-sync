// A disk that can fail at the worst moment. Because the real disk replaces files atomically,
// a crash during a write has exactly two outcomes: the old file or the new one. The simulator
// picks "the old one" by throwing before anything is stored, which models the process dying
// between writing the temporary file and renaming it.

import { assert } from '../shared/assert'
import { picture_hash_pattern } from '../shared/board_picture'
import { board_file_names, file_names, type Disk, type FileName } from '../server/storage'

export class SimulatedCrash extends Error {}

export class SimulatedDisk implements Disk {
  private readonly files = new Map<FileName, Uint8Array>()
  private readonly pictures = new Map<string, Uint8Array>()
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

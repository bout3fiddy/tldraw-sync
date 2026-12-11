// Loaded before any test file (bunfig.toml): every `bun test` run keeps its temporary files in a
// folder of its own and removes it when the run ends. Tests make folders in os.tmpdir() and most
// leave them; on the Mac the agents share, 5,460 had built up since 24 November.
//
// Bun reads TMPDIR at each os.tmpdir() call, so the tests and all they import see the run's
// folder, as does a child started with `env: { ...process.env }`. A child started with no env
// gets the environment Bun itself started with (Bun 1.3.5), so it writes where it always did.

import { afterAll } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import { run_folder_make, runs_ended_remove } from './run_folder'

const system = os.tmpdir()
runs_ended_remove(system)
const run_folder = run_folder_make(system)
process.env.TMPDIR = run_folder

// Bun runs a preload's afterAll once, after every file; it fires no 'exit' event under test.
afterAll(() => {
  try {
    fs.rmSync(run_folder, { recursive: true, force: true })
  } catch (error) {
    // A child a test left running may still be writing. The next run to start removes it.
    console.error(`The run's temporary folder stays, to go next run: ${(error as Error).message}`)
  }
})

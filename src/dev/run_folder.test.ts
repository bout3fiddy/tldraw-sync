import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { run_folder_make, run_folder_name, runs_ended_remove } from './run_folder'

test('a test run keeps its temporary files in a folder of its own', () => {
  expect(path.basename(os.tmpdir())).toBe(run_folder_name(process.pid))
  expect(fs.lstatSync(os.tmpdir()).isDirectory()).toBe(true)
})

test("a killed run's folder goes, a running one's and any other folder stay", async () => {
  const system = fs.mkdtempSync(path.join(os.tmpdir(), 'system-'))
  const ended = Bun.spawn(['true'])
  await ended.exited
  const stay = [run_folder_name(process.pid), 'bun-test-x', 'board-a']
  for (const name of [run_folder_name(ended.pid), ...stay]) fs.mkdirSync(path.join(system, name))
  fs.writeFileSync(path.join(system, run_folder_name(ended.pid), 'left'), '')
  const link = run_folder_name(ended.pid + 1_000_000)
  fs.symlinkSync(system, path.join(system, link))

  expect(runs_ended_remove(system)).toBe(1)
  expect(fs.readdirSync(system).sort()).toEqual([...stay, link].sort())
})

test("a run's folder starts empty, though a killed run with its number left one", () => {
  const system = fs.mkdtempSync(path.join(os.tmpdir(), 'system-'))
  const left = path.join(system, run_folder_name(process.pid))
  fs.mkdirSync(left)
  fs.writeFileSync(path.join(left, 'left'), '')

  expect(run_folder_make(system)).toBe(left)
  expect(fs.readdirSync(left)).toEqual([])
})

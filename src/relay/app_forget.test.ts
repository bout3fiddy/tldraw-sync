// Found in review: the step that lets old packs go read which packs numbered releases hold as
// nothing when that list failed, and let a release's pack go: a build its Macs then lose.

import { expect, test } from 'bun:test'
import { packs_forget, type Gh } from './app_forget'

const day_ms = 24 * 3600_000
const now_ms = Date.parse('2026-12-09T12:00:00Z')
const pack = (c: string) => `app-${c.repeat(64)}.pack`
const ago = (days: number) => new Date(now_ms - days * day_ms).toISOString()

function github(fail: string | null = null) {
  const deleted: string[] = []
  const gh: Gh = async (args) => {
    const said = args.join(' ')
    if (fail !== null && said.includes(fail)) throw new Error('gh failed')
    if (said.includes('releases?per_page')) return `${pack('a')}\ntldraw-sync.tar.gz\n`
    if (said.includes('releases/tags/app')) return '42\n'
    if (said.includes('releases/42/assets')) {
      const rows = [
        ['1', pack('a'), ago(90)],
        ['2', pack('b'), ago(40)],
        ['3', pack('c'), ago(2)],
        ['4', 'notes.txt', ago(90)],
        ['5', pack('d'), 'not a date'],
      ]
      return rows.map((row) => row.join('\t')).join('\n')
    }
    if (args.includes('DELETE')) {
      deleted.push(said)
      return ''
    }
    throw new Error(`unexpected gh ${said}`)
  }
  return { gh, deleted }
}

test('a pack of main a month old goes; a release\'s, a new one, and others stay', async () => {
  const { gh, deleted } = github()
  expect(await packs_forget(gh, now_ms)).toEqual([pack('b')])
  expect(deleted).toEqual(['api -X DELETE repos/{owner}/{repo}/releases/assets/2'])
})

test('a list that fails lets go of nothing', async () => {
  for (const fail of ['releases?per_page', 'releases/tags/app', 'releases/42/assets']) {
    const { gh, deleted } = github(fail)
    await expect(packs_forget(gh, now_ms)).rejects.toThrow()
    expect(deleted).toEqual([])
  }
})

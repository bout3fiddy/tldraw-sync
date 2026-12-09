// Lets go of the packs of main a month old that no numbered release holds (release.yml): bun
// src/relay/app_forget.ts, with gh signed in to the repository. A pack is let go of only when
// every list it is judged by was read whole: a list that fails, or reads as anything but what it
// should, lets go of nothing, as a numbered release's pack let go of is a build its Macs lose.

import { assert } from '../shared/assert'

export type Gh = (args: string[]) => Promise<string>

const kept_ms = 30 * 24 * 3600_000
const pack_pattern = /^app-[0-9a-f]{64}\.pack$/

export async function packs_forget(gh: Gh, now_ms: number): Promise<string[]> {
  assert(Number.isFinite(now_ms), 'packs are judged at a time')
  const releases = '.[] | select(.tag_name | test("^v[0-9]")) | .assets[].name'
  const listed = ['api', '--paginate', 'repos/{owner}/{repo}/releases?per_page=100']
  const held = await gh([...listed, '--jq', releases])
  const kept = new Set(lines(held))

  const app = (await gh(['api', 'repos/{owner}/{repo}/releases/tags/app', '--jq', '.id'])).trim()
  if (!/^\d{1,20}$/.test(app)) throw new Error(`the release "app" read as ${app.slice(0, 40)}`)
  const assets = await gh([
    'api',
    '--paginate',
    `repos/{owner}/{repo}/releases/${app}/assets?per_page=100`,
    '--jq',
    '.[] | [.id, .name, .updated_at] | @tsv',
  ])

  const old: { id: string; name: string }[] = []
  for (const line of lines(assets)) {
    const [id, name, updated] = line.split('\t')
    if (id === undefined || !/^\d{1,20}$/.test(id) || name === undefined || updated === undefined) {
      throw new Error(`an asset read as ${line.slice(0, 80)}`)
    }
    const at_ms = Date.parse(updated)
    if (!pack_pattern.test(name) || kept.has(name) || !(at_ms < now_ms - kept_ms)) continue
    old.push({ id, name })
  }

  for (const pack of old) {
    await gh(['api', '-X', 'DELETE', `repos/{owner}/{repo}/releases/assets/${pack.id}`])
  }
  assert(old.every((pack) => !kept.has(pack.name)), 'a numbered release keeps its pack')
  return old.map((pack) => pack.name)
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '')
}

async function gh_run(args: string[]): Promise<string> {
  const child = Bun.spawn(['gh', ...args], { stdout: 'pipe', stderr: 'inherit' })
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  if (code !== 0) throw new Error(`gh ${args.slice(0, 3).join(' ')} failed (${code})`)
  return out
}

if (import.meta.main) {
  const gone = await packs_forget(gh_run, Date.now())
  console.log(gone.length === 0 ? 'No pack let go of.' : `Let go of ${gone.join(', ')}.`)
}

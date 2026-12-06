// tldraw-sync.com serves the landing page's boards over https, where the canvas draws a board for
// five seconds and then nothing, unless the page carries a licence key for that address. The
// site's build keeps the key in its environment. This binds it into the built demo page, as
// the Mac binds its own into its page, and says whether it did, never what the key is.
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { license_bind, license_from_env } from './canvas_license'

type Env = Record<string, string | undefined>

export function site_license_bind(folder: string, env: Env): boolean {
  assert(path.isAbsolute(folder), 'the site is an absolute folder')
  const file = path.join(folder, 'demo.html')
  assert(fs.existsSync(file), 'the site is built before its key is bound')
  const license = license_from_env(env)

  if (license === null) return false

  const page = license_bind(fs.readFileSync(file, 'utf8'), license)
  assert(page.includes(`data-canvas-license="${license}"`), 'the key is on the page')
  fs.writeFileSync(file, page)
  return true
}

if (import.meta.main) {
  const bound = site_license_bind(path.resolve(process.argv[2] ?? 'dist-site'), process.env)
  const unbound = 'site: no canvas licence key in the environment, so over https a board goes ' +
    'blank five seconds after it opens'
  console.log(bound ? 'site: the canvas licence key is bound into demo.html' : unbound)
}

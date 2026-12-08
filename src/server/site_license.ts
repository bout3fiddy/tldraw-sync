// tldraw-sync.com serves the landing page's boards over https, where the canvas draws a board for
// five seconds and then nothing, unless the page carries a licence key for that address. The
// site's build binds ours into the built demo page, as every board binds it into its own. Its
// environment is not read: a key left there would end on a day no check here can see.
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { license_bind, license_ours } from './canvas_license'

export function site_license_bind(folder: string): void {
  assert(path.isAbsolute(folder), 'the site is an absolute folder')
  const file = path.join(folder, 'demo.html')
  assert(fs.existsSync(file), 'the site is built before its key is bound')
  const page = license_bind(fs.readFileSync(file, 'utf8'), license_ours)
  assert(page.includes(`data-canvas-license="${license_ours}"`), 'the key is on the page')
  fs.writeFileSync(file, page)
}

if (import.meta.main) {
  site_license_bind(path.resolve(process.argv[2] ?? 'dist-site'))
  console.log('site: the canvas licence key is bound into demo.html')
}

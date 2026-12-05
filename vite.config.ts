import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'

// The pinned rich-text library builds its whole schema again for every text it turns into
// HTML, and tldraw asks for that once to measure each text shape and once to draw it. The
// schema depends only on the list of extensions, which tldraw keeps as one constant, so keep
// one schema for each list. The build fails if the pinned source no longer reads as expected.
const schema_built_each_time = `function generateHTML(doc, extensions) {
\tconst schema = getSchema(extensions);`
const schema_kept = `const schemas_kept = /* @__PURE__ */ new WeakMap();
function generateHTML(doc, extensions) {
\tlet schema = schemas_kept.get(extensions);
\tif (schema === void 0) schemas_kept.set(extensions, schema = getSchema(extensions));`

// The pinned sync client sends a page's changes, and takes in the board's, once a second
// while no other page shows a cursor in the room, and thirty times a second otherwise. Nobody
// shows a cursor on this board, and a pen stroke is watched on the Mac as it is drawn, so
// both go at the screen's pace, as they did before the library drew that distinction.
const sync_paced = `const SOLO_MODE_FPS = 1;
const COLLABORATIVE_MODE_FPS = 30;`
const sync_prompt = `const SOLO_MODE_FPS = 60;
const COLLABORATIVE_MODE_FPS = 60;`

// The pinned canvas draws a pattern fill from small pictures, one for each doubling of zoom
// up to its furthest zoom in divided by its furthest zoom out. This board zooms far out to
// hold a large drawing whole, which asks for pictures tens of thousands of pixels wide; the
// browser refuses, and every pattern is left a flat tint. A pattern is never drawn larger
// than the furthest zoom in, so that is as far as the pictures need to go.
const patterns_by_range = 'return last(steps) / steps[0];'
const patterns_by_zoom_in = 'return last(steps);'

// Replaces one passage of one pinned library file. The build fails if the file is not seen,
// or no longer reads as expected.
function source_changed(name: string, file: string, from: string, to: string): Plugin {
  let applied = false
  return {
    name,
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes(file)) return null

      if (code.split(from).length !== 2) this.error(`${name}: ${file} no longer reads as expected.`)

      applied = true
      return { code: code.replace(from, to), map: null }
    },
    buildEnd() {
      if (!applied) this.error(`${name}: ${file} was not seen.`)
    },
  }
}

const tiptap_file = '/@tiptap/core/dist/index.js'
const sync_file = '/@tldraw/sync-core/dist-esm/lib/TLSyncClient.mjs'
const patterns_file = '/tldraw/dist-esm/lib/shapes/shared/defaultStyleDefs.mjs'
const rich_text_schema_kept = () =>
  source_changed('rich-text-schema-kept', tiptap_file, schema_built_each_time, schema_kept)
const sync_at_screen_pace = () =>
  source_changed('sync-at-screen-pace', sync_file, sync_paced, sync_prompt)
const patterns_drawn = () =>
  source_changed('patterns-drawn', patterns_file, patterns_by_range, patterns_by_zoom_in)

// Text is most of the app, and the iPad fetches it over the tailnet the first time it opens a
// build. Each script, stylesheet and page is written again beside itself, compressed as small
// as it goes, for the board to serve to any browser that says it can read it. Done once here,
// where a few seconds cost nothing, and never while the board is drawing.
const compressible = /\.(js|css|html|svg|json)$/
const compress_bytes_min = 1024

function precompressed(): Plugin {
  let directory = ''
  return {
    name: 'precompressed',
    apply: 'build',
    configResolved(config) {
      directory = path.resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const pending = [directory]

      while (pending.length > 0) {
        const current = pending.pop() as string

        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          const file = path.join(current, entry.name)

          if (entry.isDirectory()) pending.push(file)

          if (!entry.isFile() || !compressible.test(entry.name)) continue

          const bytes = fs.readFileSync(file)

          if (bytes.length < compress_bytes_min) continue

          const quality = { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 }
          fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(bytes, { params: quality }))
          fs.writeFileSync(`${file}.gz`, zlib.gzipSync(bytes, { level: 9 }))
        }
      }
    },
  }
}

// The client is always served as a production build by the board server.
// There is no dev server: one process, one port.
export default defineConfig({
  plugins: [
    react(),
    rich_text_schema_kept(),
    sync_at_screen_pace(),
    patterns_drawn(),
    precompressed(),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4096,

    // The board's page, and the page of a board kept as a file, which needs no board server.
    rollupOptions: { input: { index: 'index.html', demo: 'demo.html' } },
  },
})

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
  const schema = getSchema(extensions);`
const schema_kept = `const schemas_kept = /* @__PURE__ */ new WeakMap();
function generateHTML(doc, extensions) {
  let schema = schemas_kept.get(extensions);
  if (schema === void 0) schemas_kept.set(extensions, schema = getSchema(extensions));`

function rich_text_schema_kept(): Plugin {
  let applied = false
  return {
    name: 'rich-text-schema-kept',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('/@tiptap/core/dist/index.js')) return null

      if (code.split(schema_built_each_time).length !== 2) {
        this.error('The pinned @tiptap/core no longer builds its schema where expected.')
      }

      applied = true
      return { code: code.replace(schema_built_each_time, schema_kept), map: null }
    },
    buildEnd() {
      if (!applied) this.error('The rich-text schema was not kept: @tiptap/core was not seen.')
    },
  }
}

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
  plugins: [react(), rich_text_schema_kept(), precompressed()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4096,
  },
})

import react from '@vitejs/plugin-react'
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

// The client is always served as a production build by the board server.
// There is no dev server: one process, one port.
export default defineConfig({
  plugins: [react(), rich_text_schema_kept()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4096,
  },
})

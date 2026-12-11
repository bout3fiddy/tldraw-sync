// tldraw-sync.com: the landing page and its files, laid out by `bun run build:site` in dist-site
// and served by Cloudflare as files (wrangler.jsonc). This Worker runs only for the page itself,
// "/", to give an agent that asks for Markdown the page in Markdown (markdown.ts). A Worker's entry
// may export only its handlers. Deploy: a push to main (Workers Builds).

import { site_fetch } from './markdown'
import type { Assets } from './markdown'

export default {
  fetch(request: Request, env: { readonly ASSETS: Assets }): Promise<Response> {
    return site_fetch(request, env.ASSETS)
  },
}

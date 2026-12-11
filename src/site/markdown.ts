// The landing page, or the page in Markdown for an agent that asks for it (Accept: text/markdown):
// index.md, which also writes out what the page only shows in its film. The Worker in front of
// tldraw-sync.com (worker.ts) runs this for the page itself, "/"; every other file is served by
// Cloudflare as it is. Cloudflare's own Markdown for Agents needs a paid plan, and would give
// only what the page shows.

export type Assets = { fetch(request: Request): Promise<Response> }

export const page_markdown = '/index.md'
const page_markdown_link = `<${page_markdown}>; rel="alternate"; type="text/markdown"`

// Whether an Accept header asks for Markdown before the page: text/markdown is named, with a
// weight above nothing and not below text/html's. A browser never names text/markdown.
export function wants_markdown(accept: string | null): boolean {
  if (accept === null) return false
  let markdown = 0
  let html = 0
  for (const part of accept.split(',')) {
    const [type = '', ...parameters] = part.split(';').map((piece) => piece.trim().toLowerCase())
    let weight = 1
    for (const parameter of parameters) {
      const [name, value] = parameter.split('=').map((piece) => piece.trim())
      if (name === 'q') weight = Number(value)
    }
    if (!(weight >= 0 && weight <= 1)) weight = 0
    if (type === 'text/markdown') markdown = Math.max(markdown, weight)
    if (type === 'text/html') html = Math.max(html, weight)
  }
  return markdown > 0 && markdown >= html
}

// The page, or its Markdown, answered as the files are but saying that it depends on Accept, so a
// cache keeps the two apart, and where the Markdown is.
function negotiated(response: Response, type: string | null): Response {
  const headers = new Headers(response.headers)
  headers.append('Vary', 'Accept')
  headers.set('Link', page_markdown_link)
  if (type !== null) headers.set('Content-Type', type)
  const { status, statusText } = response
  return new Response(response.body, { status, statusText, headers })
}

export async function site_fetch(request: Request, assets: Assets): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname !== '/') return assets.fetch(request)

  if (wants_markdown(request.headers.get('Accept'))) {
    const method = request.method === 'HEAD' ? 'HEAD' : 'GET'
    const markdown = await assets.fetch(new Request(new URL(page_markdown, url), { method }))
    return negotiated(markdown, 'text/markdown; charset=utf-8')
  }
  return negotiated(await assets.fetch(request), null)
}

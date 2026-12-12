// The public site and the licensed canvas share a build. Keep the demo, its assets and
// existing update scripts working on their original host until the new key covers Yink.
import { site_fetch, type Assets } from './markdown'

export default {
  fetch(request: Request, env: { readonly ASSETS: Assets }): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const demo = ['/demo', '/demo/', '/demo.html'].includes(path)
    const page = ['/', '/index.html', '/index.md', '/llms.txt', '/docs'].includes(path)
    if (url.hostname === 'yink.app' && demo) {
      url.hostname = 'tldraw-sync.com'
    } else if (url.hostname === 'tldraw-sync.com' && (page || path.startsWith('/docs/'))) {
      url.hostname = 'yink.app'
    } else {
      return site_fetch(request, env.ASSETS)
    }
    return Promise.resolve(Response.redirect(url.href, 307))
  },
}

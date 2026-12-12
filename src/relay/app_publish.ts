// Packs a built app (dist/) as the handshake server fetches it: bun src/relay/app_publish.ts <dist>
// <out> writes <out>/app-<id>.pack and prints id=<id>, which release.yml publishes. The files are
// read as the board reads them (static_files_load), so the id is the one a Mac running them names.
//
// A computer that builds the app itself, as the one this is made on does, runs a build no release
// has. With the handshake server's own Cloudflare credentials (YINK_WORKERS_TOKEN and
// YINK_ACCOUNT_ID) it may put its build in the handshake server's store directly:
// bun src/relay/app_publish.ts <dist> --store

import '../runtime/yink_env'
import fs from 'node:fs'
import path from 'node:path'
import { static_files_load } from '../server/http'
import { app_files, app_id, app_pack_encode } from '../shared/app_pack'

const store_namespace = 'd369b22c9dbd46009ef9e40917a3eb6c'
const kept_seconds = 90 * 24 * 3600

async function main(argv: string[]): Promise<number> {
  const [dist, out] = argv
  if (dist === undefined || out === undefined) {
    console.error('usage: app_publish.ts <dist> <out-directory> | <dist> --store')
    return 2
  }
  const files = app_files(static_files_load(path.resolve(dist)))
  const id = await app_id(files)
  const pack = app_pack_encode(files)

  if (out !== '--store') {
    fs.mkdirSync(out, { recursive: true })
    fs.writeFileSync(path.join(out, `app-${id}.pack`), pack)
    console.log(`id=${id}`)
    return 0
  }

  const token = process.env.TLDRAW_SYNC_WORKERS_TOKEN
  const account = process.env.TLDRAW_SYNC_ACCOUNT_ID
  if (!token || !account) {
    console.error(
      "The handshake server's store needs YINK_WORKERS_TOKEN and YINK_ACCOUNT_ID.",
    )
    return 2
  }
  const at = `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces`
  const key = encodeURIComponent(`app:${id}`)
  const value = `${at}/${store_namespace}/values/${key}?expiration_ttl=${kept_seconds}`
  const answer = await fetch(value, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
    body: pack as Uint8Array<ArrayBuffer>,
  })
  if (!answer.ok) {
    console.error(`The handshake server's store answered ${answer.status}: ${await answer.text()}`)
    return 1
  }
  console.log(`id=${id} kept in the handshake server's store`)
  return 0
}

process.exit(await main(process.argv.slice(2)))

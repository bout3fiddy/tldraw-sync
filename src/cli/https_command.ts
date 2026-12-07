// `tldraw-sync https`: give this Mac a name of its own under tldraw-sync.com, so the board serves
// https on the home network and an iPad there may use its microphone and paste. It asks the
// phone book once and keeps the name and its secret beside the boards; the running board then
// points the name at this Mac and fetches the certificate by itself, and keeps both up to date.
import { assert } from '../shared/assert'
import { https_port } from '../server/own_https'
import { identity_read, identity_write, names_client } from '../server/own_name'
import { board_find } from './board_client'
import { data_directory } from './board_process'

export async function https_main(): Promise<number> {
  const directory = data_directory()
  const kept = identity_read(directory)

  if (kept !== null && 'refused' in kept) {
    process.stderr.write(`https_refused: ${kept.refused}\n`)
    return 1
  }

  let identity = kept

  if (identity === null) {
    try {
      identity = await names_client().claim()
    } catch (error) {
      process.stderr.write(`names_unreachable: ${(error as Error).message}\n`)
      return 1
    }
    identity_write(directory, identity)
  }

  assert(identity !== null && identity.name.endsWith('.tldraw-sync.com'), 'the Mac has a name')
  const found = await board_find(directory)
  const say = (line: string) => process.stdout.write(`${line}\n`)
  say(`This Mac is ${identity.name}.`)

  if (found.kind !== 'running') {
    say('Start the board (tldraw-sync start): it points the name here and fetches the certificate.')
    return 0
  }

  say('Within a minute the board points the name here and fetches its certificate, then serves')
  say(`  https://${identity.name}:${https_port(found.status.port)}`)
  say('and its QR codes lead there. It renews the certificate by itself.')
  return 0
}

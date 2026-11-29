import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { credential_pattern, owner_pattern } from '../shared/whiteboard'
import { StorageError, type Disk } from './storage'

// Only the local CLI reads the machine key. A host credential survives a daemon restart and
// cannot be transferred to another board or owner. Browsers are issued no credential.
export function machine_key(disk: Disk): string {
  let bytes = disk.read('whiteboard.key')

  if (bytes === null) {
    bytes = new TextEncoder().encode(randomBytes(32).toString('hex'))
    disk.write_atomic('whiteboard.key', bytes)
    const written = disk.read('whiteboard.key')
    assert(written !== null && written.length === bytes.length, 'the key was saved whole')
    assert(Buffer.from(bytes).equals(written), 'the issuing key survives restart')
  }

  const key = new TextDecoder().decode(bytes)

  if (!credential_pattern.test(key)) throw new StorageError('Invalid whiteboard machine key.')

  return key
}

export function takeover_key(key: string, generation: string | null) {
  assert(credential_pattern.test(key), 'the operator key derives from private machine authority')
  const token = createHmac('sha256', key)
    .update(`operator:v1:${generation ?? ''}`)
    .digest('hex')
  assert(token !== key, 'operator and machine credentials have distinct purposes')
  return token
}

export function scoped_key(
  key: string,
  scope: 'host' | 'member',
  session: string,
  owner: string,
  epoch?: string,
) {
  assert(credential_pattern.test(key), 'the signing key is complete')
  assert(board_id_pattern.test(session) && owner_pattern.test(owner), 'scope is unambiguous')
  assert(epoch === undefined || credential_pattern.test(epoch), 'a writer term is unambiguous')
  const suffix = epoch === undefined ? '' : `:${epoch}`
  return createHmac('sha256', key).update(`${scope}:${session}:${owner}${suffix}`).digest('hex')
}

export function authorized(request: Request, expected: string, header = 'authorization'): boolean {
  const bearer = request.headers.get(header)

  if (!bearer?.startsWith('Bearer ')) return false

  const supplied = bearer.slice(7)

  if (!credential_pattern.test(supplied)) return false

  assert(expected.length === supplied.length, 'both credentials have the fixed width')
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
}

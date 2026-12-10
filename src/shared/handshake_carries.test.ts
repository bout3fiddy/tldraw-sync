import { expect, test } from 'bun:test'
import { handshake_carries } from './handshake_carries'

test('the handshake server hands on the app, pairing, the home road and a meeting only', () => {
  const carried: [string, string][] = [
    ['GET', '/'],
    ['HEAD', '/s/aaaaaaaaaa000001/draw'],
    ['GET', '/assets/index.js'],
    ['GET', '/sw.js'],
    ['GET', '/api/road'],
    ['GET', '/api/road?x=1'],
    ['POST', '/api/direct'],
    ['POST', '/api/direct/more'],
    ['POST', '/api/devices/pair'],
    ['POST', '/api/devices/cookie'],
  ]
  for (const [method, path] of carried) {
    expect([method, path, handshake_carries(method, path)]).toEqual([method, path, true])
  }

  const refused: [string, string][] = [
    ['POST', '/'],
    ['PUT', '/assets/index.js'],
    ['GET', '/sync'],
    ['GET', '/sync?session=aaaaaaaaaa000001'],
    ['GET', '/api/status'],
    ['GET', '/api/direct'],
    ['GET', '/api/devices'],
    ['GET', '/api/devices/pair'],
    ['POST', '/api/road'],
    ['POST', '/api/devices'],
    ['POST', '/api/devices/forget'],
    ['POST', '/api/devices/code'],
    ['POST', '/api/direct/'],
    ['POST', '/api/direct/more/'],
    ['POST', '/api/directx'],
    ['PUT', '/api/direct'],
    ['DELETE', '/api/direct'],
    ['POST', '/api/whiteboard/chat'],
    ['GET', '/api/picture?hash=/api/road'],
  ]
  for (const [method, path] of refused) {
    expect([method, path, handshake_carries(method, path)]).toEqual([method, path, false])
  }
})

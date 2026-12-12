import { expect, test } from 'bun:test'
import { yink_env } from './yink_env'

test('Yink settings win while existing service and SDK settings survive', () => {
  const env = {
    TLDRAW_SYNC_WAY_IN: '1',
    TLDRAW_SYNC_HOME: 'old-home',
    TLDRAW_LICENSE_KEY: 'user',
    YINK_WAY_IN: '0',
    YINK_PACKS: 'catalog',
  }
  yink_env(env)
  expect(env).toMatchObject({
    TLDRAW_SYNC_WAY_IN: '0',
    TLDRAW_SYNC_HOME: 'old-home',
    TLDRAW_SYNC_PACKS: 'catalog',
    TLDRAW_LICENSE_KEY: 'user',
  })
})

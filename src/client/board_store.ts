// The live connection to the board on the Mac. Both pages use it; only the role differs.

import { getAssetUrlsByImport } from '@tldraw/assets/imports.vite'
import { useSync } from '@tldraw/sync'
import { useEffect, useMemo, useRef } from 'react'
import {
  atom,
  CollaboratorBrushOverlayUtil,
  CollaboratorHintOverlayUtil,
  CollaboratorScribbleOverlayUtil,
  CollaboratorShapeIndicatorOverlayUtil,
  type Atom,
  type TLAssetStore,
  type TLComponents,
  type TLRecord,
  type TLUser,
} from 'tldraw'
import type { TLStore } from 'tldraw'
import * as sync_core from '@tldraw/sync-core'
import type { TLPersistentClientSocket } from '@tldraw/sync-core'
import { after_paint } from './after_paint'
import { reconnect_watch } from './reconnect_watch'
import { render_heard } from './stage_render'
import { StagedSocket } from './staged_socket'
import { page_generation } from './page_generation'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { path_sync, type Role } from '../shared/constants'
import { path_picture, picture_src_drawn } from '../shared/board_picture'
import { video_src_own } from './canvas_video'
import { road_socket, road_turned } from './home_road'

// The sync library's own connection. It is exported, though left out of the published types.
type Adapter = new (uri: () => Promise<string>) => TLPersistentClientSocket<object, object>
const { ClientWebSocketAdapter } = sync_core as unknown as {
  ClientWebSocketAdapter: Adapter
}

// Fonts and icons are served by the Mac, so the board works with no internet connection.
export const asset_urls = getAssetUrlsByImport()

// Nobody else's cursor belongs on this board: there is one pen, and the stage only watches.
export const components_quiet: TLComponents = { CollaboratorCursor: null }

// The rest of another person's presence is drawn by the canvas's overlays. Each of these takes
// the place of the one it is named for and draws nothing.
const never = { isActive: () => false, getOverlays: () => [] }

class BrushQuiet extends CollaboratorBrushOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

class ScribbleQuiet extends CollaboratorScribbleOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

class HintQuiet extends CollaboratorHintOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

class IndicatorQuiet extends CollaboratorShapeIndicatorOverlayUtil {
  override isActive = never.isActive
  override getOverlays = never.getOverlays
}

export const overlays_quiet = [BrushQuiet, ScribbleQuiet, HintQuiet, IndicatorQuiet]

// A picture is kept by the board before the canvas names it (see canvas_pictures.ts), so the
// canvas library is never asked to store one. An asset is shown only from the board's own
// address for pictures, or for videos (`canvas_video.tsx`): a record that names any other
// place shows nothing.
//
// A picture is fetched no wider than it is drawn, in the screen's own pixels: the canvas says
// how large it is drawn, and asks again when the zoom settles. Whole, a board of screenshots
// cost an iPad hundreds of megabytes, and its canvas went blank. An export asks for the
// picture itself.
const asset_store: TLAssetStore = {
  upload: async () => {
    throw new Error('Images cannot be added to this board.')
  },
  resolve: (asset, context) => {
    const src = asset.props.src
    const width = 'w' in asset.props ? asset.props.w : 0

    // A video is fetched whole, in the parts its player asks for.
    if (asset.type === 'video') return video_src_own(src)

    if (typeof src !== 'string' || !src.startsWith(`${path_picture}?`)) return null

    if (context.shouldResolveToOriginal || !(Number.isInteger(width) && width >= 1)) return src

    return picture_src_drawn(src, width, width * context.screenScale * context.dpr)
  },
}

// One board session's room. The sync library adds its own `sessionId` for this connection.
export function use_board_store(role: Role, session: string) {
  const uri = useMemo(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const url = new URL(path_sync, `${protocol}://${window.location.host}`)
    url.search = `role=${role}&${board_query(session)}`
    if (page_generation) url.searchParams.set('generation', page_generation)
    return url.href
  }, [role, session])
  // The stage tells a connected pen apart from another stage by this name.
  // Nobody is named on this board. With a current user the canvas would write a record of
  // them into the drawing each time a page opened, and the drawing is only what was drawn.
  const users = useMemo(() => ({ currentUser: atom<TLUser | null>('board user', null) }), [])

  const loading = useMemo(() => ({ whole: atom('board whole', true), finish: () => {} }), [uri])
  const socket = useRef<StagedSocket | null>(null)
  const connect = useMemo(() => {
    // As the sync library builds its own connection, with its two names for this page.
    return (query: { sessionId: string; storeId: string }) => {
      const address = new URL(uri)
      address.searchParams.set('sessionId', query.sessionId)
      address.searchParams.set('storeId', query.storeId)

      // The Mac's screen takes a drawing whole: it is quick, and its picture is of all of it.
      if (role !== 'draw') {
        return watched(new ClientWebSocketAdapter(() => road_socket(address.href)))
      }

      // Only an empty page asks for the drawing in parts: its first connection.
      const first = new URL(address)
      first.searchParams.set('parts', '1')
      let asked = false
      const plain = new ClientWebSocketAdapter(async () => {
        const href = asked ? address.href : first.href
        asked = true
        return road_socket(href)
      })

      const staged = watched(new StagedSocket(plain, after_paint, loading.whole))
      socket.current = staged
      loading.finish = () => staged.finish()
      return staged
    }
  }, [uri, role, loading])
  // The board speaks to a stage over this connection only to ask it to render something.
  const heard = useMemo(
    () => (data: unknown) => (role === 'stage' ? render_heard(session, data) : undefined),
    [role, session],
  )
  const board = useSync({ connect, assets: asset_store, users, onCustomMessageReceived: heard })
  const store = board.status === 'synced-remote' ? board.store : null

  // Known before the canvas first renders: what it mounts asks whether the drawing is whole.
  if (store !== null) loadings.set(store, loading)

  useEffect(() => {
    if (store !== null) socket.current?.watch((id) => store.has(id as TLRecord['id']))
  }, [store])
  return board
}

// A connection that is made again when an attempt hangs, for as long as it is kept.
function watched<S extends TLPersistentClientSocket<object, object>>(socket: S): S {
  const unwatch = reconnect_watch(socket)

  // Coming home or leaving, the connection is made again by the road now open (home_road.ts).
  const unturn = road_turned(() => socket.restart())
  const close = socket.close.bind(socket)
  assert(typeof unwatch === 'function', 'the watch can be let go')
  socket.close = () => {
    unwatch()
    unturn()
    close()
  }
  return socket
}

// Whether a board's store holds its whole drawing yet, and how to hurry what is still coming.
export type BoardLoading = {
  readonly whole: Atom<boolean>
  finish: () => void
}

const loadings = new WeakMap<TLStore, BoardLoading>()

export function board_loading(store: TLStore): BoardLoading | null {
  return loadings.get(store) ?? null
}

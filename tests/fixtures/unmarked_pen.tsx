// Pre-cutover wire behavior for the stale-client journey. No generation parameter is sent.
import { useSync } from '@tldraw/sync'
import { createRoot } from 'react-dom/client'
import { Tldraw, type TLAssetStore } from 'tldraw'
import 'tldraw/tldraw.css'

const session = location.pathname.split('/')[2]
const uri = `ws://${location.host}/sync?role=draw&session=${session}`
const assets: TLAssetStore = {
  upload: async () => {
    throw new Error('No fixture uploads')
  },
  resolve: () => null,
}

function UnmarkedPen() {
  const room = useSync({ uri, assets })
  return (
    <section className="surface" style={{ position: 'fixed', inset: 0 }}>
      {room.status === 'synced-remote' && (
        <Tldraw
          store={room.store}
          hideUi
          onMount={(editor) => {
            editor.updateInstanceState({ isPenMode: true })
            editor.setCurrentTool('draw')
          }}
        />
      )}
    </section>
  )
}

createRoot(document.getElementById('root')!).render(<UnmarkedPen />)

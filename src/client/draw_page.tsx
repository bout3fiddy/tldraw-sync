// The iPad edits the shared scene. Camera and drawing view choices are local to this screen.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DefaultSizeStyle, useValue, type Editor } from 'tldraw'
import { use_pair_token } from './board_pair'
import { use_board_menu } from './board_menu'
import { use_board_store } from './board_store'
import { ChatButton, ChatDrawer, use_chat_open } from './chat_drawer'
import { ChatPane } from './chat_pane'
import { use_board_chat } from './chat_state'
import { use_linked } from './use_linked'
import { native_history_install, revert_request } from './native_history'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { Notice, use_notice } from './notice'
import { Surface } from './surface'
import { camera_fit } from './surface_fit'
import { pen_ink_set, ToolStrip } from './tool_strip'

export function DrawPage({ session, title }: { session: string; title: string }) {
  const board = use_board_store('draw', session)
  const linked = use_linked(session)
  const [editor, editor_set] = useState<Editor | null>(null)
  const { token, forget } = use_pair_token(session)
  const online = board.status === 'synced-remote' && board.connectionStatus !== 'offline'
  const [chat_open, chat_open_set] = use_chat_open('draw')
  const chat = { session, token, linked, online, editor, viewing: chat_open }
  const [notice, notice_show] = use_notice()
  const forget_pairing = useCallback(() => {
    if (!forget()) notice_show('Cannot clear device storage. Clear site data before sharing.')
  }, [forget, notice_show])
  const mount = use_draw_mount(session, token, notice_show, editor_set)
  const views = useMemo(() => new NativeViewChoice(), [session])
  const [fit_pending, fit_pending_set] = useState(false)
  useLayoutEffect(() => {
    if (!fit_pending || chat_open) return

    fit_pending_set(false)
    fit(editor)
  }, [fit_pending, chat_open, editor])

  if (board.status === 'loading') return <Notice text="Opening the board" />

  if (board.status === 'error') {
    return <Notice text="The board is not answering. Start it on your Mac, then reload." />
  }

  return (
    <main className="board board--draw" data-linked={linked} data-chat={chat_open}>
      <Surface store={board.store} onMount={mount} visibility={views.visibility}>
        {editor !== null && <ToolStrip />}
        <NativeViews choice={views} />
      </Surface>
      {notice && <Notice floating text={notice} />}
      <DrawingMenu editor={editor} forget={token === null ? null : forget_pairing} />
      <DrawChat
        key={token === null ? 'unpaired' : 'paired'}
        chat={chat}
        title={title}
        setOpen={chat_open_set}
        onOpenCanvas={() => {
          chat_open_set(false)
          fit_pending_set(true)
        }}
      />
      {!linked && !online && (
        <Notice floating text="Lost the Mac. Keep drawing: strokes sync when it is back." />
      )}
    </main>
  )
}

function DrawChat({ chat, title, setOpen, onOpenCanvas }: {
  chat: Parameters<typeof use_board_chat>[0]
  title: string
  setOpen: (open: boolean) => void
  onOpenCanvas: () => void
}) {
  const talk = use_board_chat(chat, chat.token !== null)
  return (
    <>
      <div className="corner">
        <ChatButton
          open={chat.viewing}
          unread={talk.unread}
          onToggle={() => setOpen(!chat.viewing)}
        />
      </div>
      <ChatDrawer role="draw" open={chat.viewing} onClose={() => setOpen(false)}>
        <ChatPane
          role="draw"
          title={title}
          linked={chat.linked}
          online={chat.online}
          paired={chat.token !== null}
          {...talk}
          onOpenCanvas={onOpenCanvas}
        />
      </ChatDrawer>
    </>
  )
}

function fit(editor: Editor | null) {
  const box = editor?.getCurrentPageBounds()

  if (editor && box) camera_fit(editor, box)
}

function DrawingMenu({ editor, forget }: { editor: Editor | null; forget: (() => void) | null }) {
  const empty = useValue('empty', () => !editor?.getCurrentPageShapeIds().size, [editor])
  const items = useMemo(
    () => [
      { label: 'Fit drawing', run: () => fit(editor), disabled: empty },
      ...(forget ? [{ label: 'Forget pairing', run: forget, disabled: false }] : []),
    ],
    [editor, empty, forget],
  )
  use_board_menu(items)
  return null
}

function use_draw_mount(
  session: string,
  token: string | null,
  notice_show: (text: string) => void,
  editor_set: (editor: Editor | null) => void,
) {
  const token_current = useRef(token)
  token_current.current = token
  return useCallback(
    (editor: Editor) => {
      editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
      pen_ink_set(editor)
      editor.setCurrentTool('draw')
      editor.setStyleForNextShapes(DefaultSizeStyle, 's')
      editor.updateInstanceState({ isGridMode: true, isPenMode: navigator.maxTouchPoints > 0 })
      const revert = revert_request(session, () => token_current.current)
      const uninstall = native_history_install(editor, revert, notice_show)

      // The strip's reactive availability checks must subscribe to the shared history.
      editor_set(editor)
      return () => {
        uninstall()
        editor_set(null)
      }
    },
    [session, notice_show, editor_set],
  )
}

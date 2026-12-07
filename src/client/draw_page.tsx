// The iPad edits the shared scene. Camera and drawing view choices are local to this screen.
import { BoardScripts } from './board_scripts'
import { ScriptsLayer } from './scripts_layer'
import { use_steady_online } from './steady_online'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DefaultSizeStyle, useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { AgentMarks } from './agent_marks'
import { AgentMarksLayer } from './agent_marks_layer'
import { PlaceGo, PlaceWash, use_place_go } from './place_go'
import { use_board_menu } from './board_menu'
import { use_board_store } from './board_store'
import { ChatButton, ChatDrawer, chat_drawer_id, use_chat_open } from './chat_drawer'
import { ChatPane } from './chat_pane'
import { use_board_chat } from './chat_state'
import { CommentStore } from './comment_store'
import { comments_parse } from '../shared/shape_comments'
import { ShapeComments } from './shape_comments'
import { use_linked } from './use_linked'
import { native_history_install, revert_request } from './native_history'
import { native_ink_scope_install } from './native_ink_scope'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { pair_listen } from './chat_delivery'
import { Notice, use_notice } from './notice'
import { canvas_pictures_install, picture_add, picture_choose } from './canvas_pictures'
import { removal_repaint_install } from './removal_repaint'
import { icon_offline } from './icons'
import { HoldPaste, paste_asked } from './hold_paste'
import { PasteBox } from './paste_box'
import { pencil_chat_boundary, pencil_contact_install } from './pencil_contact'
import { pencil_tools } from './pencil_selection'
import { Surface } from './surface'
import { view_render_expect, view_render_install } from './view_render_batches'
import { camera_fit } from './surface_fit'
import { view_keep_install } from './view_keep'
import { pen_ink_set, talk_start, ToolStrip } from './tool_strip'
import { TalkBoard, TalkMarks, TalkStrip, type TalkBoardValue } from './talk_board'
import { TalkTake } from './talk_take'
import { TalkThreads } from './talk_threads'
import { UndoLog } from './undo_log'
import { UndoLogPanel, use_undo_log } from './undo_log_panel'

// Opened from a pairing address, the page says what came of it: the link alone shows nothing.
const pair_done = 'This device is paired with the Mac.'
const pair_spent =
  'That pairing link is used or too old. Run tldraw-sync pair on the Mac for another.'

function use_pair_notice(notice_show: (text: string) => void) {
  useEffect(
    () => pair_listen((paired) => notice_show(paired ? pair_done : pair_spent)),
    [notice_show],
  )
}

export function DrawPage({ session, title }: { session: string; title: string }) {
  const board = use_board_store('draw', session)
  const linked = use_linked(session)
  const [editor, editor_set] = useState<Editor | null>(null)
  const synced = board.status === 'synced-remote'
  const online = use_steady_online(synced && board.connectionStatus !== 'offline') && synced
  const [chat_open, chat_open_set] = use_chat_open('draw')
  const chat = { session, linked, online, editor, viewing: chat_open }
  const [notice, notice_show] = use_notice()
  use_pair_notice(notice_show)
  const views = useMemo(() => new NativeViewChoice(), [session])
  const log = useMemo(() => new UndoLog(), [session])
  const logging = use_undo_log(log, editor, online)
  const comments = useMemo(() => new CommentStore(session), [session])
  useEffect(() => () => comments.dispose(), [comments])
  const marks = useMemo(() => new AgentMarks(session), [session])
  const scripts = useMemo(() => new BoardScripts(session, 'draw', views), [session, views])
  const mount = use_draw_mount(session, views, notice_show, editor_set, log)
  const take = use_talk_take(session, notice_show, chat_open_set)
  const talk_board = use_talk_board(session, editor, take, chat_open)
  const fit_pending_set = use_fit_pending(chat_open, editor)

  if (board.status === 'loading') return <Notice text="Opening the board" />

  if (board.status === 'error') {
    return <Notice text="The board is not answering. Start it on your Mac, then reload." />
  }

  view_render_expect(board.store, views)

  const page = (
    <main className="board board--draw" data-linked={linked} data-chat={chat_open}>
      <Surface
        store={board.store}
        initial_tool="draw"
        onMount={mount}
        visibility={scripts.visibility}
        tools={pencil_tools}
      >
        {editor !== null && <ToolStrip />}
        {editor !== null && <ShapeComments store={comments} />}
        {editor !== null && <TalkMarks take={take} />}
        {editor !== null && <TalkThreads take={take} />}
        <TalkStrip take={take} />
        <AgentMarksLayer store={marks} />
        <PlaceWash />
        <ScriptsLayer store={scripts} />
        <NativeViews choice={views} />
      </Surface>
      {notice && <Notice floating text={notice} />}
      {logging && <UndoLogPanel log={log} />}
      <DrawingMenu editor={editor} session={session} take={take} notice_show={notice_show} />
      <DrawChat
        chat={chat}
        comments={comments}
        marks={marks}
        title={title}
        setOpen={chat_open_set}
        onOpenCanvas={() => {
          chat_open_set(false)
          fit_pending_set(true)
        }}
      />
      {!linked && !online && (
        <Notice floating icon={icon_offline} text={lost_text} />
      )}
    </main>
  )
  return <TalkBoard.Provider value={talk_board}>{page}</TalkBoard.Provider>
}

// What the chat and the canvas are told of this board, the same until one of these changes.
function use_talk_board(...board: [string, Editor | null, TalkTake, boolean]): TalkBoardValue {
  const [session, editor, take, chat_open] = board
  return useMemo(() => ({ session, editor, take, chat_open }), board)
}

// The drawing is fitted once the chat has closed over it, not while it still covers the page.
function use_fit_pending(chat_open: boolean, editor: Editor | null) {
  const [fit_pending, fit_pending_set] = useState(false)
  useLayoutEffect(() => {
    if (!fit_pending || chat_open) return

    fit_pending_set(false)
    fit(editor)
  }, [fit_pending, chat_open, editor])
  return fit_pending_set
}

// This page's talk while sketching: one take at a time, ended when the page lets go of the
// board, and its troubles said where the canvas says its own.
function use_talk_take(
  session: string,
  notice_show: (text: string) => void,
  chat_open_set: (open: boolean) => void,
): TalkTake {
  const take = useMemo(() => new TalkTake(session), [session])
  const trouble = useValue('talk trouble', () => take.trouble.get(), [take])
  const newest = useValue('talk newest', () => take.held.get().at(-1)?.id ?? null, [take])
  useEffect(() => () => take.dispose(), [take])

  // A stopped take is a draft in the chat: the chat opens on each, to be sent or thrown away.
  useEffect(() => {
    if (newest !== null) chat_open_set(true)
  }, [newest, chat_open_set])
  useEffect(() => {
    if (trouble === '') return

    // Said once: the same trouble again is said again.
    notice_show(trouble)
    take.trouble.set('')
  }, [take, trouble, notice_show])
  return take
}

type Talk = ReturnType<typeof use_board_chat>

// The chat sends the canvas's comments, as its one durable request, and says what it holds
// of a send begun before a reload.
function use_comment_port(comments: CommentStore, talk: Talk) {
  const { composer, composer_props, chat } = talk
  const latest = useRef(composer)
  latest.current = composer
  const reason = !composer_props.online
    ? 'Lost the Mac'
    : !composer_props.linked || chat.denied
      ? 'No agent linked'
      : composer.busy || composer.pending !== null
        ? 'Sending the last message'
        : chat.items === null || !composer.readable
          ? 'Opening the chat'
          : null
  useEffect(() => {
    comments.port.set({ reason, send: (...send) => latest.current.aside(...send) })
    return () => {
      comments.port.set(null)
    }
  }, [comments, reason])
  // Comments sent again from the chat and refused there come back to the canvas.
  const { returned, returned_set } = composer
  useEffect(() => {
    if (returned === null) return

    const back = comments_parse(returned.send.text ?? '')

    if (back !== null) comments.restore(back, returned.message)

    returned_set(null)
  }, [comments, returned, returned_set])
  const pending = composer.pending?.request_id ?? null
  useEffect(() => {
    if (composer.busy) return

    const held = chat.items?.flatMap((item) => item.request_id ?? []) ?? null
    comments.reconcile(pending, held)
  }, [comments, pending, chat.items, composer.busy])
}

function DrawChat({
  chat,
  comments,
  marks,
  title,
  setOpen,
  onOpenCanvas,
}: {
  chat: Parameters<typeof use_board_chat>[0]
  comments: CommentStore
  marks: AgentMarks
  title: string
  setOpen: (open: boolean) => void
  onOpenCanvas: () => void
}) {
  const talk = use_board_chat(chat)
  use_comment_port(comments, talk)
  useEffect(
    () => marks.read(talk.chat.items, talk.chat.messages, talk.chat.agents ?? []),
    [marks, talk.chat],
  )
  useLayoutEffect(() => {
    if (!chat.editor || !chat.viewing) return

    const board = chat.editor.getContainer().closest<HTMLElement>('.board')
    assert(board !== null, 'the editing surface belongs to a board')
    const drawer = board.querySelector<HTMLElement>(`#${chat_drawer_id}`)
    assert(drawer !== null, 'the open drawer belongs to the drawing board')
    return pencil_chat_boundary(chat.editor, drawer, board)
  }, [chat.editor, chat.viewing])
  const close = useCallback(() => setOpen(false), [setOpen])
  const go = use_place_go(chat.editor, chat.viewing, close)
  return (
    <PlaceGo.Provider value={go}>
      <div className="corner">
        <ChatButton open={chat.viewing} {...talk} onToggle={() => setOpen(!chat.viewing)} />
      </div>
      <ChatDrawer role="draw" open={chat.viewing} onClose={() => setOpen(false)}>
        <ChatPane
          role="draw"
          title={title}
          linked={chat.linked}
          online={chat.online}
          {...talk}
          onOpenCanvas={onOpenCanvas}
        />
      </ChatDrawer>
    </PlaceGo.Provider>
  )
}

const lost_text = 'Lost the Mac. Keep drawing: strokes sync when it is back.'

function fit(editor: Editor | null) {
  const box = editor?.getCurrentPageBounds()

  if (editor && box) camera_fit(editor, box)
}

type MenuProps = {
  editor: Editor | null
  session: string
  take: TalkTake
  notice_show: (text: string) => void
}

function DrawingMenu({ editor, session, take, notice_show }: MenuProps) {
  const [pasting, pasting_set] = useState(false)
  const talking = useValue('talking', () => take.phase.get() !== 'idle', [take])
  const empty = useValue('empty', () => !editor?.getCurrentPageShapeIds().size, [editor])
  const items = useMemo(
    () => [
      { label: 'Fit drawing', run: () => fit(editor), disabled: empty },
      {
        label: 'Add picture',
        run: () => editor && picture_choose(editor, session, notice_show),
        disabled: editor === null,
      },
      { label: 'Paste picture', run: () => pasting_set(true), disabled: editor === null },

      // What holding the pen does, for keys and for hands that cannot hold.
      {
        label: 'Talk while sketching',
        run: () => editor && talk_start(editor, take),
        disabled: editor === null || talking || take.ability === 'none',
      },
    ],
    [editor, empty, session, take, talking, notice_show],
  )
  use_board_menu(items)

  if (editor === null) return null

  return (
    <>
      {paste_asked() && <HoldPaste editor={editor} session={session} notice_show={notice_show} />}
      {pasting && (
        <PasteBox
          onPicture={(file) => void picture_add(editor, session, file, notice_show)}
          onNothing={() => notice_show('There is no picture to paste. Copy one first.')}
          onClose={() => pasting_set(false)}
        />
      )}
    </>
  )
}

function use_draw_mount(
  session: string,
  views: NativeViewChoice,
  notice_show: (text: string) => void,
  editor_set: (editor: Editor | null) => void,
  log: UndoLog,
) {
  return useCallback(
    (editor: Editor) => {
      editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
      pen_ink_set(editor)
      editor.setCurrentTool('draw')
      editor.setStyleForNextShapes(DefaultSizeStyle, 's')
      editor.updateInstanceState({ isGridMode: true, isPenMode: navigator.maxTouchPoints > 0 })
      const revert = revert_request(session)
      const stop_contact = pencil_contact_install(editor)
      const unbatch = view_render_install(editor, views)
      const unscope = native_ink_scope_install(editor, views)
      const uninstall = native_history_install(editor, revert, notice_show, log)
      const stop_repaint = removal_repaint_install(editor)
      const stop_pictures = canvas_pictures_install(editor, session, notice_show)
      const stop_view = view_keep_install(editor, session)

      // The strip's reactive availability checks must subscribe to the shared history.
      editor_set(editor)
      return () => {
        stop_view()
        stop_pictures()
        stop_repaint()
        uninstall()
        unscope()
        unbatch()
        stop_contact()
        editor_set(null)
      }
    },
    [session, views, notice_show, editor_set, log],
  )
}

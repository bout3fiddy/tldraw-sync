// The iPad edits the shared scene. Camera and drawing view choices are local to this screen.
import { BoardPages, page_opening_install } from './board_pages_view'
import { BoardScripts } from './board_scripts'
import { ScriptsLayer } from './scripts_layer'
import { use_steady_online } from './steady_online'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DefaultSizeStyle, useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { AgentMarks } from './agent_marks'
import { AgentMarksLayer } from './agent_marks_layer'
import { use_canvas_open } from './canvas_open'
import { PlaceGo, PlaceWash, use_place_go } from './place_go'
import { use_board_store } from './board_store'
import { ChatButton, ChatDrawer, chat_drawer_id, use_chat_open } from './chat_drawer'
import { ChatPane } from './chat_pane'
import { use_board_chat } from './chat_state'
import { CommentLasso, CommentLassoTool } from './comment_lasso'
import { CommentLassoLayer } from './comment_lasso_layer'
import { CommentStore } from './comment_store'
import { comments_parse } from '../shared/shape_comments'
import { ShapeComments } from './shape_comments'
import { use_linked } from './use_linked'
import { native_history_install, revert_request } from './native_history'
import { native_ink_scope_install } from './native_ink_scope'
import { NativeViewChoice, NativeViews } from './native_view_choice'
import { Notice, use_notice } from './notice'
import { canvas_pictures_install, picture_paste } from './canvas_pictures'
import { eraser_ink_first_install } from './eraser_ink_first'
import { removal_repaint_install } from './removal_repaint'
import { icon_offline } from './icons'
import { use_line_blocked } from './line_notice'
import { finger_board_install } from './finger_board'
import { pencil_seen, pencil_watch_install, touch_screen } from './finger'
import { pencil_chat_boundary, pencil_contact_install } from './pencil_contact'
import { pencil_tools } from './pencil_selection'
import { Surface } from './surface'
import { view_render_expect, view_render_install } from './view_render_batches'
import { view_keep_install } from './view_keep'
import { canvas_middle_install } from './canvas_middle'
import { after_paint } from './after_paint'
import { pen_ink_set, pointer_tool, ToolStrip } from './tool_strip'
import { TalkBoard, TalkMarks, TalkStrip, type TalkBoardValue } from './talk_board'
import { TalkTake } from './talk_take'
import { TalkThreads } from './talk_threads'
import { UndoLog } from './undo_log'
import { UndoLogPanel, use_undo_log } from './undo_log_panel'
import { follow_page_turned, use_follow_page } from './follow_bindings'
import { use_features } from './features_data'
import { use_board_menu } from './board_menu'
import { use_board_multiplayer } from './multiplayer_data'
import { GuestAsks, GuestsStone, InviteSheet, people_room } from './multiplayer_owner'
import type { PeopleRoom } from './chat_rooms'

type DrawProps = { session: string; title: string; started_ms: number | null }

export function DrawPage({ session, title, started_ms }: DrawProps) {
  const board = use_board_store('draw', session)
  const linked = use_linked(session)
  const [editor, editor_set] = useState<Editor | null>(null)
  const synced = board.status === 'synced-remote'
  const online = use_steady_online(synced && board.connectionStatus !== 'offline') && synced
  const blocked = use_line_blocked() !== null
  const [chat_open, chat_open_set] = use_chat_open('draw', session)
  use_follow_page(session, editor)
  const chat = { session, linked, online, editor, viewing: chat_open }
  const [notice, notice_show] = use_notice()
  const { views, log, comments, lasso, marks, scripts } = use_draw_stores(session)
  const logging = use_undo_log(log, editor, online)
  const mount = use_draw_mount(session, started_ms, views, notice_show, editor_set, log)
  const take = use_talk_take(session, notice_show, chat_open_set)
  const talk_board = use_talk_board(session, editor, take, chat_open)
  const open_canvas = use_canvas_open(session, editor, chat_open, chat_open_set)
  const mp = use_draw_multiplayer(session, title)

  if (board.status === 'loading') return <Notice text="Opening the board" />
  if (board.status === 'error') {
    return <Notice text="The board is not answering. Start it on your computer, then reload." />
  }
  view_render_expect(board.store, views)

  const turn_page = editor === null ? undefined : () => follow_page_turned(session, editor)
  const paste = async () => {
    if (editor) await picture_paste(editor, session, notice_show)
  }
  const annotate = () => {
    if (editor) lasso.toggle(editor)
  }
  return (
    <TalkBoard.Provider value={talk_board}>
      <main className="board board--draw" data-linked={linked} data-chat={chat_open}>
        <DrawSurface
          store={board.store}
          editor={editor}
          mount={mount}
          paste={paste}
          annotate={annotate}
          comments={comments}
          lasso={lasso}
          take={take}
          marks={marks}
          scripts={scripts}
          views={views}
          notice_show={notice_show}
        />
        {editor && (
          <BoardPages editor={editor} title={title} started_ms={started_ms} onTurn={turn_page} />
        )}
        {notice && <Notice floating text={notice} />}
        {logging && <UndoLogPanel log={log} />}
        <DrawChat
          chat={chat}
          comments={comments}
          marks={marks}
          title={title}
          setOpen={chat_open_set}
          extra={mp.chat_extra}
          people={mp.people}
          onOpenCanvas={open_canvas}
        />
        {mp.overlay}
        {!linked && !online && !blocked && <Notice floating icon={icon_offline} text={lost_text} />}
      </main>
    </TalkBoard.Provider>
  )
}

const draw_tools = [...pencil_tools, CommentLassoTool]

function DrawSurface(props: {
  store: Parameters<typeof Surface>[0]['store']
  editor: Editor | null
  mount: Parameters<typeof Surface>[0]['onMount']
  paste: () => Promise<void>
  annotate: () => void
  comments: CommentStore
  lasso: CommentLasso
  take: TalkTake
  marks: AgentMarks
  scripts: BoardScripts
  views: NativeViewChoice
  notice_show: (text: string) => void
}) {
  const {
    store,
    editor,
    mount,
    paste,
    annotate,
    comments,
    lasso,
    take,
    marks,
    scripts,
    views,
    notice_show,
  } = props
  return (
    <Surface
      store={store}
      initial_tool="draw"
      onMount={mount}
      visibility={scripts.visibility}
      tools={draw_tools}
    >
      {editor && <ToolStrip paste={paste} annotate={annotate} />}
      {editor && <ShapeComments store={comments} lasso={lasso} />}
      {editor && (
        <CommentLassoLayer
          lasso={lasso}
          comments={comments}
          take={take}
          notice_show={notice_show}
        />
      )}
      {editor && <TalkMarks take={take} />}
      {editor && <TalkThreads take={take} />}
      <TalkStrip take={take} />
      <AgentMarksLayer store={marks} />
      <PlaceWash />
      <ScriptsLayer store={scripts} />
      <NativeViews choice={views} />
    </Surface>
  )
}

function use_draw_stores(session: string) {
  const views = useMemo(() => new NativeViewChoice(), [session])
  const log = useMemo(() => new UndoLog(), [session])
  const comments = useMemo(() => new CommentStore(session), [session])
  useEffect(() => () => comments.dispose(), [comments])
  const lasso = useMemo(() => new CommentLasso(), [session])
  useEffect(() => () => lasso.dispose(), [lasso])
  const marks = useMemo(() => new AgentMarks(session), [session])
  const scripts = useMemo(() => new BoardScripts(session, 'draw', views), [session, views])
  return { views, log, comments, lasso, marks, scripts }
}

// What the chat and the canvas are told of this board, the same until one of these changes.
function use_talk_board(...board: [string, Editor | null, TalkTake, boolean]): TalkBoardValue {
  const [session, editor, take, chat_open] = board
  return useMemo(() => ({ session, editor, take, chat_open }), board)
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
    ? 'Lost the computer'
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
  extra,
  people,
  onOpenCanvas,
}: {
  chat: Parameters<typeof use_board_chat>[0]
  comments: CommentStore
  marks: AgentMarks
  title: string
  setOpen: (open: boolean) => void
  extra?: (agents: readonly string[]) => import('react').ReactNode
  people?: PeopleRoom
  onOpenCanvas: (page?: string) => void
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
          extra={extra?.(talk.chat.crew)}
          people={people}
          onOpenCanvas={onOpenCanvas}
        />
      </ChatDrawer>
    </PlaceGo.Provider>
  )
}

const lost_text = 'Lost the computer. Keep drawing: strokes sync when it is back.'

// Guests, on a board whose multiplayer is on: the menu's Invite guest, the invite, a guest's
// words for an agent in the agent's chat, the people's chat in the list of chats, and, while the
// chat is put away, who is at the door or here, at the top of the board.
function use_draw_multiplayer(session: string, title: string) {
  const flags = use_features()
  const mp_on = flags?.multiplayer === true
  const mp = use_board_multiplayer(session, mp_on)
  const [invite_open, invite_open_set] = useState(false)
  const [people_open, people_open_set] = useState(false)
  const [seen, seen_set] = useState(0)
  const heard = mp.state.messages.filter((message) => message.author_kind === 'guest').length
  useEffect(() => {
    if (people_open) seen_set(heard)
  }, [people_open, heard])
  const menu = useMemo(
    () =>
      mp_on ? [{ label: 'Invite guest', run: () => invite_open_set(true), disabled: false }] : [],
    [mp_on],
  )
  use_board_menu(menu)
  if (!mp_on) return { chat_extra: undefined, people: undefined, overlay: null }

  const { guests, knocks } = mp.state
  const admit = (id: string) => void mp.admit(id)
  const asking = mp.state.drafts.some((draft) => draft.state === 'pending')
  const chat_extra = (agents: readonly string[]) =>
    asking ? (
      <GuestAsks drafts={mp.state.drafts} agents={agents} onDecide={mp.decide_draft} />
    ) : null
  const people = people_room({
    messages: mp.state.messages,
    guests,
    knocks,
    open: people_open,
    choose: people_open_set,
    seen,
    onManage: () => invite_open_set(true),
    onAdmit: admit,
    onPost: mp.post_people,
  })
  const overlay = (
    <>
      <GuestsStone guests={guests} knocks={knocks} onOpen={() => invite_open_set(true)} />
      {invite_open && (
        <InviteSheet
          board_title={title}
          invite={mp.invite}
          knocks={knocks}
          guests={guests}
          error={mp.error}
          onCreate={() => void mp.invite_create()}
          onAdmit={admit}
          onDeny={(id) => void mp.deny(id)}
          onKick={(id) => void mp.kick(id)}
          onEndRoom={() => void mp.end_room()}
          onClose={() => invite_open_set(false)}
        />
      )}
    </>
  )
  return { chat_extra, people, overlay }
}

function use_draw_mount(
  session: string,
  started_ms: number | null,
  views: NativeViewChoice,
  notice_show: (text: string) => void,
  editor_set: (editor: Editor | null) => void,
  log: UndoLog,
) {
  return useCallback(
    (editor: Editor) => {
      editor.user.updateUserPreferences({ colorScheme: 'light', isDynamicSizeMode: true })
      pen_ink_set(editor)
      editor.setStyleForNextShapes(DefaultSizeStyle, 's')
      editor.updateInstanceState({ isGridMode: true, isPenMode: touch_screen() && pencil_seen() })
      const revert = revert_request(session)
      const stop_contact = pencil_contact_install(editor)
      const stop_finger = finger_board_install(editor)
      const stop_pencil = pencil_watch_install(editor, notice_show)
      const unbatch = view_render_install(editor, views)
      const unscope = native_ink_scope_install(editor, views)
      const uninstall = native_history_install(editor, revert, notice_show, log)
      const stop_repaint = removal_repaint_install(editor)
      const stop_pictures = canvas_pictures_install(editor, session, notice_show)
      const stop_eraser = eraser_ink_first_install(editor)
      // The page this device was on comes to the front before its camera is taken up.
      const stop_page = page_opening_install(editor, session, started_ms)
      const stop_view = view_keep_install(editor, session)
      const stop_middle = canvas_middle_install(editor)

      // A board opens with nothing held, so a finger that only meant to move around draws
      // nothing: the person's phone scribbled where they had meant to move the board. The pen
      // is put down once the board is on screen, as entering the pointer lays out every shape
      // on the page, the views not shown too, and would hold up the first paint.
      const stop_held = after_paint(() => {
        if (editor.isIn('draw.idle')) editor.setCurrentTool(pointer_tool)
      })

      // The strip's reactive availability checks must subscribe to the shared history.
      editor_set(editor)
      return () => {
        stop_held()
        stop_middle()
        stop_view()
        stop_page()
        stop_eraser()
        stop_pictures()
        stop_repaint()
        uninstall()
        unscope()
        unbatch()
        stop_contact()
        stop_finger()
        stop_pencil()
        editor_set(null)
      }
    },
    [session, started_ms, views, notice_show, editor_set, log],
  )
}

// The words of a chat message, set for reading. An agent's answer is read as light Markdown:
// a lead, paragraphs, headings, lists with hanging markers, quotes, links and code. A
// person's own message stays exactly as typed. In both, paths, file names, keys and names
// from code are set in brick monospace, with places to break that add nothing to the copy.
// Everything is rendered as React text: no message can become markup, run code, or fetch.

import { answer_pinned } from '../shared/agent_marks'
import {
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { assert, unreachable } from '../shared/assert'
import { comments_parse, type ShapeComment } from '../shared/shape_comments'
import { take_named } from '../shared/take'
import { code_tokens } from './chat_code'
import {
  address_shown,
  inline_parse,
  markup_blocks,
  reference_pieces,
  slip_leaves,
  type Block,
  type Inline,
  type Leaf,
  type ListItem,
} from './chat_markup'
import { icon_copied, icon_copy, icon_recenter } from './icons'
import { PlaceGo } from './place_go'
import { TalkSlip } from './talk_card'
import { text_copy } from './text_copy'
import './chat_message.css'
import { Button } from './button'

// Keys pressed in a message's links and code stay in the chat: arrows scroll code, not the
// canvas. Escape still reaches the drawer, which closes.
function keys_kept(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Escape') event.stopPropagation()
}

// An answer that pins comments to shapes reads as its words, then the comments as the
// numbered list they are on the canvas.
export function AnswerText({ text }: { text: string }) {
  const pinned = useMemo(() => answer_pinned(text), [text])
  const blocks = useMemo(() => markup_blocks(pinned?.lead ?? text), [pinned, text])
  return (
    <div className="chat-text">
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} />
      ))}
      {pinned && <SlipComments comments={pinned.comments} />}
    </div>
  )
}

export function SlipText({ text }: { text: string }) {
  const comments = useMemo(() => comments_parse(text), [text])
  const leaves = useMemo(() => slip_leaves(text), [text])

  if (comments !== null) return <SlipComments comments={comments} />

  // What was said while sketching reads as its phrases, each beside its strokes.
  if (take_named(text) !== null) return <TalkSlip text={text} />

  return (
    <p className="chat__words">
      {leaves.map((leaf, index) => (
        <LeafView key={index} leaf={leaf} />
      ))}
    </p>
  )
}

// A step an agent took, as an answer's words are shown: its command in code, its files and
// folders as names, its strong words strong.
export function StepWords({ text }: { text: string }) {
  const content = useMemo(() => inline_parse(text), [text])
  return <InlineList content={content} />
}

// Comments pinned to shapes read as the numbered list they were on the canvas. The shapes'
// ids are for the agent; the reader sees how many each comment is about, when more than one.
// On a page with a canvas each comment is also its place: a press brings the view there.
function SlipComments({ comments }: { comments: readonly ShapeComment[] }) {
  return (
    <ol className="chat__comments">
      {comments.map((comment, index) => (
        <CommentRow key={index} comment={comment} n={index + 1} />
      ))}
    </ol>
  )
}

function CommentRow({ comment, n }: { comment: ShapeComment; n: number }) {
  const go = useContext(PlaceGo)
  const [gone, gone_set] = useState(false)
  const words = (
    <>
      <span className="chat__comment-n" aria-hidden="true">
        {n}
      </span>
      <span>
        {comment.text}
        {comment.ids.length > 1 && <small> · {comment.ids.length} shapes</small>}
        {gone && <small> · not on the board now</small>}
      </span>
    </>
  )

  if (go === null) return <li>{words}</li>

  return (
    <li data-place="true">
      <button
        type="button"
        className="chat__place"
        aria-label={`Show on the canvas: ${comment.text}`}
        onClick={() => gone_set(!go({ ids: comment.ids, line: comment.line }))}
        onKeyDown={keys_kept}
      >
        {words}
        <span className="chat__place-go" aria-hidden="true">
          {icon_recenter}
        </span>
      </button>
    </li>
  )
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case 'paragraph':
      return (
        <p className="chat-text__paragraph" data-lead={block.lead}>
          <InlineList content={block.content} />
        </p>
      )
    case 'heading':
      return (
        <h3 className="chat-text__heading">
          <InlineList content={block.content} />
        </h3>
      )
    case 'quote':
      return (
        <blockquote className="chat-text__quote">
          <InlineList content={block.content} />
        </blockquote>
      )
    case 'list':
      return <ListView ordered={block.ordered} items={block.items} />
    case 'code':
      return <CodeBlock language={block.language} text={block.text} />
    case 'rule':
      return <hr className="chat-text__rule" />
    default:
      return unreachable(block)
  }
}

// The gutter is as wide as the widest marker, so wrapped lines align with the words.
function ListView({ ordered, items }: { ordered: boolean; items: readonly ListItem[] }) {
  assert(items.length >= 1, 'a list has an item')
  const marker_length_max = Math.max(...items.map((item) => item.marker.length))
  const gutter_em = marker_length_max <= 2 ? 1.65 : 1.65 + 0.55 * (marker_length_max - 2)
  const style = { '--chat-gutter': `${gutter_em}em` } as CSSProperties
  const Tag = ordered ? 'ol' : 'ul'
  return (
    <Tag className="chat-text__list" style={style}>
      {items.map((item, index) => (
        <li key={index} className="chat-text__item" data-depth={item.depth}>
          <span className="chat-text__marker">{item.marker}</span>
          <span className="chat-text__item-words">
            <InlineList content={item.content} />
          </span>
        </li>
      ))}
    </Tag>
  )
}

function InlineList({ content }: { content: readonly Inline[] }) {
  return (
    <>
      {content.map((inline, index) => (
        <InlineView key={index} inline={inline} />
      ))}
    </>
  )
}

function InlineView({ inline }: { inline: Inline }) {
  if (inline.kind === 'strong' || inline.kind === 'emphasis') {
    const Tag = inline.kind === 'strong' ? 'strong' : 'em'
    return (
      <Tag>
        {inline.children.map((leaf, index) => (
          <LeafView key={index} leaf={leaf} />
        ))}
      </Tag>
    )
  }

  return <LeafView leaf={inline} />
}

function LeafView({ leaf }: { leaf: Leaf }) {
  switch (leaf.kind) {
    case 'text':
      return <>{leaf.text}</>
    case 'reference':
    case 'code':
      return (
        <code className={`chat-text__${leaf.kind}`}>
          <Breakable text={leaf.text} />
        </code>
      )
    case 'link':
      return <LinkView text={leaf.text} href={leaf.href} />
    default:
      return unreachable(leaf)
  }
}

// A link that is its own address shows its place on one line, the middle giving way on a
// narrow thread, and is named by the whole address. A link with its own words shows those.
function LinkView({ text, href }: { text: string; href: string }) {
  const shown = address_shown({ text, href })
  return (
    <a
      className="chat-text__link"
      href={href}
      title={href}
      {...(link_own(href) ? {} : { target: '_blank' })}
      rel="noopener noreferrer nofollow"
      referrerPolicy="no-referrer"
      onKeyDown={keys_kept}
      {...(shown === null ? {} : { 'aria-label': href, 'data-address': true })}
    >
      {shown === null ? (
        text
      ) : (
        <>
          <span className="chat-text__link-start">{shown.start}</span>
          {shown.end !== '' && <span className="chat-text__link-end">{shown.end}</span>}
        </>
      )}
    </a>
  )
}

// A link to this board's own address opens in place. From an icon on the home screen a new
// window opens in the browser, which keeps none of what the icon keeps, its pairing above all:
// a pairing link tapped in the icon's chat pairs the icon.
export function link_own(href: string): boolean {
  if (typeof location === 'undefined') return false

  try {
    return new URL(href).origin === location.origin
  } catch {
    return false
  }
}

function Breakable({ text }: { text: string }) {
  const pieces = reference_pieces(text)
  return (
    <>
      {pieces.map((piece, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {piece}
        </Fragment>
      ))}
    </>
  )
}

// Code keeps its shape: it scrolls sideways in its own sheet, never the chat. Scrollable, it
// takes the keyboard focus. A line cut at the well's inner edge says there is more. In the
// well, at its top right beside the first line, one press copies the whole of it.
function CodeBlock({ language, text }: { language: string | null; text: string }) {
  const tokens = useMemo(() => code_tokens(text, language), [text, language])
  const scroller = use_code_scroll()
  return (
    <div className="chat-code">
      <pre className="chat-code__scroll" ref={scroller} onKeyDown={keys_kept}>
        <code>
          {tokens.map((token, index) =>
            token.kind === 'plain' ? (
              token.text
            ) : (
              <span key={index} className={`chat-code__${token.kind}`}>
                {token.text}
              </span>
            ),
          )}
        </code>
      </pre>
      <CodeCopy text={text} code={scroller} />
    </div>
  )
}

// How long the tick stays after a copy.
const copied_shown_ms = 1600

// Copies the code exactly as sent. It ticks while copied; where the clipboard refuses, the
// code is selected instead, for the iPad's own Copy.
function CodeCopy({ text, code }: { text: string; code: RefObject<HTMLPreElement | null> }) {
  const [copied, copied_set] = useState(false)
  useEffect(() => {
    if (!copied) return

    const timer = window.setTimeout(() => copied_set(false), copied_shown_ms)
    return () => window.clearTimeout(timer)
  }, [copied])
  const press = () => {
    void text_copy(text).then((done) => {
      if (done) return copied_set(true)

      const element = code.current

      if (element === null) return

      const range = document.createRange()
      range.selectNodeContents(element)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    })
  }
  return (
    <Button
      kind="icon"
      className="chat-code__copy"
      data-copied={copied}
      aria-label={copied ? 'Copied' : 'Copy code'}
      onClick={press}
      onKeyDown={keys_kept}
    >
      {copied ? icon_copied : icon_copy}
    </Button>
  )
}

function use_code_scroll() {
  const scroller = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const element = scroller.current

    if (!element) return

    const update = () => {
      if (element.scrollWidth - element.clientWidth > 1) element.tabIndex = 0
      else element.removeAttribute('tabindex')
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return scroller
}

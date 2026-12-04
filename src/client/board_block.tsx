// A block on the canvas: a text shape whose meta says it is a range of a file
// (`src/shared/board_block.ts`). The shape stays tldraw's own, measured, selected, moved and
// edited as any text. Around it this draws a card, the path and the line numbers; over it, the
// same words coloured as the chat colours code. None of that is stored: it is derived from the
// shape each time it is drawn, here and in the picture an agent fetches.

import { useMemo, type CSSProperties } from 'react'
import {
  DefaultFontFaces,
  getDisplayValues,
  resolveLineHeightPx,
  TextShapeUtil,
  useColorMode,
  useValue,
  type SvgExportContext,
  type TLTextShape,
} from 'tldraw'
import { block_card, block_read, block_title, type Block } from '../shared/board_block'
import { code_lines, rich_lines } from './code_lines'
import './chat_message.css'
import './board_block.css'

// In a picture, the card and its shadow reach this far past the text on every side.
const overhang_px = 160

type Face = { family: string; size_px: number; line_px: number; color: string }
type FaceProps = {
  block: Block
  rich_text: unknown
  width: number
  height: number
  face: Face
  numbered: boolean
  painted: boolean
  scale: number
}

export class SurfaceText extends TextShapeUtil {
  // A block's card lies outside the text the canvas measures, so it is never taken off the
  // screen by that measure alone.
  override canCull(shape: TLTextShape) {
    return block_read(shape.meta) === null && super.canCull(shape)
  }

  // Comments are set in italics, so a block asks for that face as well as the upright one.
  override getFontFaces(shape: TLTextShape) {
    const faces = super.getFontFaces(shape)
    const coloured = shape.props.font === 'mono' && block_read(shape.meta)?.language != null
    return coloured ? [...faces, DefaultFontFaces.tldraw_mono.italic.normal] : faces
  }

  override component(shape: TLTextShape) {
    const stock = super.component(shape)
    const editor = this.editor
    const editing = useValue('block edited', () => editor.getEditingShapeId() === shape.id, [
      editor,
      shape.id,
    ])
    const mode = useColorMode()
    const block = block_read(shape.meta)

    if (block === null) return stock

    const painted = !editing && rich_lines(shape.props.richText) !== null
    return (
      <>
        <BlockFace {...this.face_props(shape, block, mode)} painted={painted} />
        <div className="board-block__stock" data-painted={painted}>
          {stock}
        </div>
      </>
    )
  }

  override toSvg(shape: TLTextShape, ctx: SvgExportContext) {
    const block = block_read(shape.meta)

    if (block === null) return super.toSvg(shape, ctx)

    // The export scales the whole shape itself, so the face is drawn at its own size.
    const props = this.face_props(shape, block, ctx.colorMode)
    const side_px = overhang_px * 2
    return (
      <foreignObject
        x={-overhang_px}
        y={-overhang_px}
        width={props.width + side_px}
        height={props.height + side_px}
        className="tl-export-embed-styles"
      >
        <div style={{ position: 'absolute', top: overhang_px, left: overhang_px }}>
          <BlockFace {...props} painted scale={1} />
        </div>
      </foreignObject>
    )
  }

  // The face, size and line the canvas sets this shape's words in, and the box it measured.
  private face_props(shape: TLTextShape, block: Block, mode: 'light' | 'dark') {
    const values = getDisplayValues(this, shape, mode)
    const { width, height } = this.getMinDimensions(shape)
    const face = {
      family: values.fontFamily,
      size_px: values.fontSize,
      line_px: resolveLineHeightPx(values.fontSize, values.lineHeight),
      color: values.color,
    }
    return {
      block,
      rich_text: shape.props.richText,
      width: Math.ceil(width),
      height: Math.ceil(height),
      face,
      numbered: shape.props.autoSize,
      scale: shape.props.scale,
    }
  }
}

function BlockFace({ block, rich_text, width, height, face, numbered, painted, scale }: FaceProps) {
  const lines = useMemo(() => rich_lines(rich_text), [rich_text])
  const tokens = useMemo(
    () => (lines === null ? null : code_lines(lines.join('\n'), block.language)),
    [lines, block.language],
  )
  const last = block.first + (lines?.length ?? 1) - 1
  const numbers = useMemo(
    () => (lines ?? []).map((_, index) => block.first + index).join('\n'),
    [lines, block.first],
  )
  const style = {
    width,
    height,
    transform: `scale(${scale})`,
    fontFamily: face.family,
    fontSize: face.size_px,
    lineHeight: `${face.line_px}px`,
    color: face.color,
    '--block-digits': String(last).length,
    '--block-head': `${block_card.head_px}px`,
    '--block-pad': `${block_card.pad_px}px`,
    '--block-foot': `${block_card.foot_px}px`,
    '--block-gap': `${block_card.gutter_px}px`,
    '--block-min': `${block_card.min_px}px`,
  }
  return (
    <div className="board-block" style={style as CSSProperties}>
      <div className="board-block__card">
        <div className="board-block__title">
          {lines === null ? block.label : block_title(block, lines.length)}
        </div>
      </div>
      {numbered && lines !== null && <div className="board-block__numbers">{numbers}</div>}
      {painted && tokens !== null && (
        <div className="board-block__paint">
          {tokens.map((line, index) => (
            <p key={index}>
              {line.map((token, at) =>
                token.kind === 'plain' ? (
                  token.text
                ) : (
                  <span key={at} className={`chat-code__${token.kind}`}>
                    {token.text}
                  </span>
                ),
              )}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}

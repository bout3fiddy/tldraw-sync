// See what was drawn: a picture of some shapes with what lies around them, or of one area of
// the page, and the box each shape in it is drawn in. The Mac's stage renders it with the
// canvas itself; when no stage is open, one is opened, as fetch does, unless --no-open.

import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import {
  area_parse,
  area_valid,
  render_ids_count_max,
  render_route,
  shape_ids_parse,
  type RenderAsk,
} from '../shared/board_render'
import { board_query } from '../shared/board_session'
import { png_size } from '../shared/png'
import { page_id_pattern } from '../shared/take'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request, type ApiAnswer } from './board_client'
import { output_directory, session_find, stage_open, type Options } from './commands'
import { refusal } from './native_commands'
import { exit_codes, failure, success, type Outcome } from './output'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'

const render_help = 'tldraw-sync whiteboard-render --help'

// A stage just opened may not hear the first request: its canvas mounts after it connects.
// It is asked at most this many times, each wait bounded by the board.
const render_asks_after_open_max = 3

const usage = (message: string) =>
  failure('usage_error', message, { action: 'fix_usage', command: render_help })

// What the flags ask to see, or why they ask for nothing.
export function render_ask_of(options: Options): RenderAsk | Outcome {
  const { shapes, area, page } = options

  if ((shapes === undefined) === (area === undefined)) {
    return usage('Give --shapes <id,id,…> or --area=<x,y,w,h>, one of them.')
  }

  if (page !== undefined && (area === undefined || !page_id_pattern.test(page))) {
    return usage('Give --page <page:id> with --area, for the page the area is of.')
  }

  if (shapes !== undefined) {
    const ids = shape_ids_parse(shapes)
    const ask = ids && { shapes: ids }
    return ask ?? usage(`Give --shapes 1 to ${render_ids_count_max} shape ids, each once.`)
  }

  const box = area_parse(area!)
  const asked = box && { area: box, ...(page !== undefined && { page }) }
  return asked ?? usage('Give --area=<x,y,w,h> in page units, w and h above 0.')
}

export async function render_command(binding: Binding, options: Options): Promise<Outcome> {
  const ask = render_ask_of(options)

  if ('kind' in ask) return ask

  const port = await board_port()

  if (typeof port !== 'number') return port

  let answer = await render_request(port, binding, ask)

  if (answer_code(answer) !== 'stage_closed') return render_saved(answer, binding, options)

  const stage = await stage_opened(binding, options.no_open)

  if (stage !== null) return stage

  for (let ask_count = 1; ask_count <= render_asks_after_open_max; ask_count += 1) {
    answer = await render_request(port, binding, ask)

    if (answer_code(answer) !== 'render_not_ready') break
  }

  return render_saved(answer, binding, options)
}

const answer_code = (answer: ApiAnswer) => (answer.kind === 'answer' ? answer.body.code : null)

function render_request(port: number, binding: Binding, ask: RenderAsk): Promise<ApiAnswer> {
  const route = `${whiteboard_path}${render_route}?${board_query(binding.session)}`
  return api_request(port, route, JSON.stringify(ask), binding_headers(binding))
}

// Opens the board's stage and waits for it, or says why not. Null once it is open.
async function stage_opened(binding: Binding, no_open: boolean): Promise<Outcome | null> {
  const found = await session_find(binding.session)

  if ('kind' in found) return found

  if (!no_open) return stage_open(found.status, false, false)

  return failure(
    'stage_closed',
    'The stage that renders the board is closed.',
    {
      action: 'ask_human',
      message: `Open ${found.status.stage_url} on the computer, then ask again.`,
    },
    exit_codes.not_ready,
  )
}

function render_saved(answer: ApiAnswer, binding: Binding, options: Options): Outcome {
  if (answer.kind !== 'answer' || answer.status !== 200) return render_refusal(answer)

  const { session, document_hash, bounds, scale, width, height, shapes, shapes_count } = answer.body
  const png = typeof answer.body.png === 'string' ? Buffer.from(answer.body.png, 'base64') : null
  const size = png && png_size(png)

  if (
    session !== binding.session ||
    size === null ||
    size.width_px !== width ||
    size.height_px !== height ||
    !area_valid(bounds) ||
    typeof scale !== 'number' ||
    !Array.isArray(shapes)
  ) {
    return failure('invalid_response', 'Unexpected response from the board.', {
      action: 'ask_human',
      message: 'Update the board and the CLI together.',
    })
  }

  const file = path.resolve(options.out ?? render_path(binding.session))
  png_write(file, png!)
  const data = { path: file, session, document_hash, bounds, scale, width, height, shapes }
  const counted = { ...data, shapes_count }
  const counted_text = shapes_count === 1 ? '1 shape' : `${String(shapes_count)} shapes`
  const human = `Rendered ${counted_text}, ${width} by ${height} pixels, to ${file}`
  return success('render_saved', human, file, counted)
}

// The board's own code and sentence. A stage that is not there or not ready is worth a retry.
function render_refusal(answer: ApiAnswer): Outcome {
  const code = answer.kind === 'answer' ? answer.body.code : null
  const retry = `${render_help.replace(' --help', '')} --binding <file> … --json`

  if (code === 'render_not_ready' || code === 'stage_closed') {
    const message = code === 'stage_closed'
      ? 'The stage that renders the board is closed.'
      : 'The stage did not render the picture in time.'
    return failure(code, message, { action: 'retry', command: retry }, exit_codes.not_ready)
  }

  if (code === 'area_empty') {
    const message = 'No shape lies in that area: it is free to draw in.'
    const next = { action: 'fix_usage' as const, command: render_help }
    return failure('area_empty', message, next, exit_codes.board_empty)
  }

  const refused = refusal(answer, render_help)
  const missing = answer.kind === 'answer' ? answer.body.missing : undefined

  if (refused.kind !== 'failure' || !Array.isArray(missing)) return refused

  return { ...refused, data: { missing: missing.slice(0, render_ids_count_max) } }
}

function render_path(session: string): string {
  const directory = path.join(output_directory(session), 'native')
  const file = path.join(directory, `render-${Date.now()}-${process.pid}.png`)
  assert(path.isAbsolute(file), 'a picture path is absolute')
  return file
}

// Written aside and renamed, so a reader never sees half a picture.
function png_write(file: string, png: Uint8Array): void {
  assert(png.byteLength > 0, 'a picture is never empty')
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const partial = `${file}.${process.pid}.partial`
  fs.writeFileSync(partial, png, { mode: 0o600 })
  fs.renameSync(partial, file)
  assert(fs.statSync(file).size === png.byteLength, 'the saved picture is whole')
}

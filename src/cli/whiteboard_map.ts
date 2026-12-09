// whiteboard-map: where things are on a board, without reading the scene. Each page's shapes
// are grouped into regions, each given with the area it takes and its words; --find answers
// where the shapes holding some words are. An area is what whiteboard-render and
// whiteboard-scene take, to see or read that part alone.

import { page_id_pattern } from '../shared/take'
import type { Binding } from '../shared/whiteboard'
import { page_items, type SceneRecord } from './board_context'
import {
  area_text, box_rounded, boxes_touch, map_found_max, regions_of, type Region,
} from './board_map'
import type { Options } from './commands'
import { scene_fetch } from './native_commands'
import { failure, success, type Outcome } from './output'
import { board_port } from './session_commands'

const region_words_max = 40
const find_chars_max = 200
const map_help = 'tldraw-sync whiteboard-map --help'

const usage = (message: string) =>
  failure('usage_error', message, { action: 'fix_usage', command: map_help })

export type PageMap = {
  page: string
  name: string
  shapes: number
  regions: { area: string; shapes: number; words: string[] }[]
}
export type Found = { page: string; id: string; area: string; region: string; words: string }

export async function map_command(binding: Binding, options: Options): Promise<Outcome> {
  const { page, find } = options

  if (page !== undefined && !page_id_pattern.test(page)) return usage('Give --page <page:id>.')

  if (find !== undefined && (find.trim() === '' || find.length > find_chars_max)) {
    return usage(`Give --find some words, at most ${find_chars_max} characters.`)
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const scene = await scene_fetch(port, binding)

  if ('kind' in scene) return scene

  const pages = scene.records.filter(
    (record) => record.typeName === 'page' && (page === undefined || record.id === page),
  )

  if (pages.length === 0) return usage('Give --page a page of this board, as its brief names.')

  const { session, base_sequence } = scene

  if (find !== undefined) {
    const found = map_find(scene.records, pages, find)
    const lines = found.map((one) => `${one.page} ${one.area} ${one.id}: ${one.words}`)
    const human = lines.length > 0 ? lines.join('\n') : 'No shape holds those words.'
    return success('map_found', human, String(found.length), { session, base_sequence, found })
  }

  const maps = pages.map((record) => page_map(scene.records, record))
  const human = maps.map(map_text).join('\n\n')
  return success('map_read', human, String(maps.length), { session, base_sequence, pages: maps })
}

export function page_map(records: readonly SceneRecord[], page: SceneRecord): PageMap {
  const items = page_items(records, page.id)
  const regions = regions_of(items).map((region) => ({
    area: area_text(region.box),
    shapes: region.ids.length,
    words: region.words.slice(0, region_words_max),
  }))
  return { page: page.id, name: page.name ?? page.id, shapes: items.length, regions }
}

function map_text(map: PageMap): string {
  const lines = map.regions.map(
    (region) => `- ${region.area} (${region.shapes}): ${region.words.join(' · ')}`,
  )
  return [`Page "${map.name}" (${map.page}): ${map.shapes} shapes`, ...lines].join('\n')
}

// The shapes whose words hold every word asked for, in any case and order, each with its own
// area and the area of the region around it.
export function map_find(
  records: readonly SceneRecord[],
  pages: readonly SceneRecord[],
  find: string,
): Found[] {
  const asked = find.toLowerCase().split(/\s+/u).filter((word) => word !== '')
  const found: Found[] = []

  for (const page of pages) {
    const items = page_items(records, page.id)
    const hits = items.filter((item) => {
      const words = (item.words ?? '').toLowerCase()
      return item.words !== null && asked.every((word) => words.includes(word))
    })
    const regions: Region[] = hits.length > 0 ? regions_of(items) : []

    for (const hit of hits.slice(0, map_found_max - found.length)) {
      const region = regions.find(({ ids }) => ids.includes(hit.id))
      const around = region ?? regions.find(({ box }) => boxes_touch(box, hit.box))
      found.push({
        page: page.id,
        id: hit.id,
        area: area_text(box_rounded(hit.box)),
        region: area_text(around?.box ?? box_rounded(hit.box)),
        words: hit.words!,
      })
    }
  }

  return found
}

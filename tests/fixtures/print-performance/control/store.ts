// Detached benchmark store, never connected to a sync room.
import {
  createTLSchema,
  createTLStore,
  DocumentRecordType,
  PageRecordType,
  TLDOCUMENT_ID,
  type TLPage,
  type TLPageId,
  type TLRecord,
} from 'tldraw'
import { cleaned_page_id } from '../../../../src/shared/canvas_types'

const schema = createTLSchema()

export function canvas_store(records: TLRecord[]) {
  const all = [
    DocumentRecordType.create({ id: TLDOCUMENT_ID }),
    PageRecordType.create({
      id: cleaned_page_id as TLPageId,
      name: 'Control',
      index: 'a1' as TLPage['index'],
    }),
    ...records,
  ]
  const initialData = Object.fromEntries(all.map((record) => [record.id, record]))
  return createTLStore({ schema, initialData })
}

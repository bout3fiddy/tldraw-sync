import path from 'node:path'
import { generation_headers } from '../shared/generation'
import type { Binding } from '../shared/whiteboard'
import { data_directory } from './board_process'
import { private_text } from './whiteboard_file'

export function binding_headers(binding: Binding) {
  return {
    'x-board-crops': '1',
    'x-board-pictures': '1',
    authorization: `Bearer ${binding.token}`, 'x-board-owner': binding.owner,
    ...generation_headers(binding.generation),
  }
}

export function machine_headers() {
  const key = private_text(path.join(data_directory(), 'whiteboard.key'))
  return { authorization: `Bearer ${key}` }
}

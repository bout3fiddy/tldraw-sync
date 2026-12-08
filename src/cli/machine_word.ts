// What the person calls the computer the board runs on, for what the command line says to them:
// a Mac is a Mac, and anything else, Linux in its container too, is this computer.
import { assert } from '../shared/assert'

export function machine_word(platform: string = process.platform): 'Mac' | 'computer' {
  assert(platform.length > 0, 'a platform has a name')
  return platform === 'darwin' ? 'Mac' : 'computer'
}

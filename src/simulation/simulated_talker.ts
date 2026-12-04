// A person talking while they sketch, and the listener that hears them, as the board sees
// both: pieces of a take sent in order, a piece sent again when no answer came, and now and
// then a listener asking for sound and saying what it heard. The model is what the board has
// acknowledged, piece by piece: after any restart the board holds exactly that, no less and
// no more.

import type { BoardTakes } from '../server/board_takes'
import { assert } from '../shared/assert'
import type { Piece } from '../shared/take'
import type { Prng } from './prng'

export const talker_stats_zero = { pieces_kept: 0, phrases_heard: 0, takes_stopped: 0 }
type TalkerStats = typeof talker_stats_zero

const webm = [0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]
const phrases_per_take_max = 2
const pieces_per_phrase_max = 4

export class SimulatedTalker {
  private take = 0

  // What the board has acknowledged of the take in hand.
  private phrases_closed = 0
  private pieces_open = 0
  private end_ms = 0
  private start_ms = 0

  constructor(
    private readonly prng: Prng,
    private readonly stats: TalkerStats,
  ) {}

  private id(): string {
    return `00000000-0000-4000-8000-${String(this.take).padStart(12, '0')}`
  }

  // The next piece a page would send: the one after the last the board acknowledged. A piece
  // that got no answer is this same piece, sent again.
  private next(): Piece {
    const closed = this.pieces_open + 1 >= pieces_per_phrase_max || this.prng.chance(0.4)
    const bytes = this.pieces_open === 0 ? webm : [this.pieces_open, 7, 7]
    return {
      take: this.id(),
      page: 'page:page',
      phrase: this.phrases_closed + 1,
      piece: this.pieces_open,
      start_ms: this.start_ms,
      end_ms: this.end_ms + 1000,
      ids: [`shape:talk${this.phrases_closed}`],
      closed,
      audio: Buffer.from(bytes).toString('base64'),
    }
  }

  // One thing a talking page or its listener does. A crash inside it is the caller's to
  // catch: the model moves only when the board has answered.
  act(takes: BoardTakes): string {
    if (this.prng.chance(0.3)) return this.hear(takes)

    if (this.phrases_closed >= phrases_per_take_max && this.pieces_open === 0) {
      assert(takes.stop(this.id(), this.end_ms) === 'kept', 'a take in hand is stopped')
      this.stats.takes_stopped += 1
      this.take += 1
      this.phrases_closed = this.pieces_open = this.end_ms = this.start_ms = 0
      return 'talk stop'
    }

    const piece = this.next()
    const outcome = takes.piece(piece)
    assert(outcome === 'kept', `a piece sent in order is kept, not ${outcome}`)
    assert(takes.piece(piece) === 'kept', 'the same piece sent again is kept already')
    this.stats.pieces_kept += 1
    this.end_ms = piece.end_ms
    this.pieces_open = piece.closed ? 0 : this.pieces_open + 1

    if (piece.closed) {
      this.phrases_closed += 1
      this.start_ms = piece.end_ms
    }

    return `talk piece ${piece.phrase}.${piece.piece}`
  }

  private hear(takes: BoardTakes): string {
    const sound = takes.hear_next()

    if (sound === null) return 'talk hear nothing'

    assert(sound.bytes.length > 0 && sound.pieces >= 1, 'there is sound to hear')
    const words = this.prng.chance(0.8) ? `heard ${sound.phrase}` : ''
    assert(takes.heard(sound.take, sound.phrase, sound.pieces, words) === 'kept', 'heard is kept')

    if (sound.whole && words !== '') this.stats.phrases_heard += 1

    return `talk heard ${sound.phrase} ${sound.whole ? 'whole' : 'so far'}`
  }

  // The board holds exactly what it acknowledged of the take in hand.
  check(takes: BoardTakes): void {
    const view = takes.view(this.id())
    const begun = this.phrases_closed > 0 || this.pieces_open > 0
    assert((view !== null) === begun, 'the board has the take once a piece was acknowledged')

    if (view === null) return

    const open = view.phrases.filter((phrase) => phrase.state === 'open').length
    assert(open === (this.pieces_open > 0 ? 1 : 0), 'only the phrase being said is open')
    assert(view.phrases.length === this.phrases_closed + open, 'every acknowledged phrase is kept')
    assert(view.length_ms === this.end_ms, 'the take is as long as its last acknowledged piece')
    assert(!view.stopped, 'the take in hand has not been stopped')
  }
}

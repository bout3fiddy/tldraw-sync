import { pictures_deliverable, pictures_level, type PicturesLevel } from './crop_images'
import type { ServerSocket } from '../runtime/serve'
import type { BoardMember } from '../shared/board_member'
import { assert, AssertionError } from '../shared/assert'
import { request_frame, stream_busy, stream_detached } from '../shared/request_stream'
import { events_count_max, whiteboard_protocol } from '../shared/whiteboard'
import type { BoardRegistry } from './board_registry'
import { authorized } from './whiteboard_keys'

type Peer = Pick<ServerSocket<unknown>, 'send' | 'close'>

// No subscription is installed until the authenticated upgrade opens. Register, then catch up
// synchronously from the durable queue. A commit before registration is seen by catch-up; a later
// commit wakes the same reader. Connections never keep a cold room or an event body alive.
export class RequestListener {
  private readonly seen = new Set<string>()
  private unsubscribe: (() => void) | null = null
  private credit = true

  private constructor(
    private registry: BoardRegistry,
    private session: string,
    private owner: string,
    private member: BoardMember,
    private current: () => boolean,
    private pictures: PicturesLevel,
  ) {}

  static admit(request: Request, registry: BoardRegistry, key: string | undefined, local: boolean) {
    const url = new URL(request.url)
    const session = url.searchParams.get('session')

    if (!local || !session || !key || request.method !== 'GET' || request.headers.has('origin')) {
      return null
    }

    if (url.searchParams.get('protocol') !== String(whiteboard_protocol)) return null

    const owner = request.headers.get('x-board-owner')
    const member = registry.member_for_owner(session, owner)

    if (!owner || !member) return null

    const term = registry.credential(key, session, owner)

    if (!authorized(request, term)) return null

    const current = () =>
      registry.member_for_owner(session, owner)?.id === member.id &&
      registry.credential(key, session, owner) === term
    return new RequestListener(
      registry,
      session,
      owner,
      member,
      current,
      pictures_level(request.headers),
    )
  }

  open(peer: Peer): void {
    assert(this.unsubscribe === null, 'one subscription per upgraded peer')

    if (!this.current()) return peer.close(stream_detached)

    assert(this.seen.size === 0 && this.credit, 'catch-up starts with no prior deliveries')
    this.unsubscribe = this.registry.subscribe(this.session, (detached) => {
      if (detached) this.stop(peer, stream_detached)
      else this.pump(peer)
    }, this.member.id)

    if (!this.unsubscribe) return peer.close(stream_busy)

    this.registry.listener_seen(this.session)
    this.pump(peer)
  }

  next(peer: Peer, message: unknown): void {
    if (!this.unsubscribe) return

    if (message !== 'next' || this.credit) return this.stop(peer, 1002)

    this.credit = true
    this.pump(peer)
  }

  private pump(peer: Peer): void {
    if (!this.current()) return this.stop(peer, stream_detached)

    assert(this.unsubscribe !== null, 'registration precedes every scan, including catch-up')

    if (!this.credit) return

    try {
      const room = this.registry.board(this.session)

      if (room.kind !== 'board') return this.stop(peer, 1013)

      assert(room.board.session === this.session, 'no listener can cross boards')

      const claim = this.registry.managed(this.session) ? this.member : undefined

      if (!pictures_deliverable(this.pictures, room.board.events.eligible(claim?.id, true))) {
        return this.stop(peer, 1002)
      }

      const sent = room.board.events.stream_send(this.seen, claim, (event) => {
        assert(!this.seen.has(event.id), 'a live connection never repeats a request')
        assert(this.seen.size < events_count_max, 'there is space for this pending request')
        const frame = request_frame(this.session, this.owner, event)
        this.registry.listener_seen(this.session)
        this.seen.add(event.id)
        this.credit = false
        return peer.send(frame)
      })

      if (sent !== null && sent <= 0) this.stop(peer, 1013)
    } catch (error) {

      // Exposure I/O may fail after the Send itself committed. Fail only this transport.
      if (error instanceof AssertionError) throw error

      this.stop(peer, 1011)
    }
  }

  private stop(peer: Peer, code: number): void {
    assert(code !== 1000, 'a server refusal is never reported as graceful EOF')
    this.close()
    peer.close(code)
  }

  close(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.seen.clear()
  }
}

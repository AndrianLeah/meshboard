// Everything that keeps a board alive outside this tab: the local copy, the peers (or the server, in
// server.ts), presence.
import { keepStorage, openLocalCopy } from './persistence.ts'
import { joinBoardRoom } from './p2p.ts'
import type { TransportOptions } from './p2p.ts'
import { createPresence } from './presence.ts'
import type { Presence } from './presence.ts'
import type { RoomError } from './room.ts'
import type { Store } from '../core/store.ts'
import type { BoardToken } from '../core/types.ts'

/** What the board screen needs, whoever the board is shared through. */
export interface Connection {
  /** resolves once the copy stored in this browser is loaded, or can't be */
  ready: Promise<void>
  /** calls `fn` once if this browser can't keep its copy */
  onStorageFail: (fn: () => void) => void
  presence: Presence
  /** teammates connected right now */
  peerCount: () => number
  onError: (fn: (error: RoomError) => void) => () => void
  destroy: () => Promise<void>
}

/** Connects a board to its peers. */
export function connect(store: Store, token: BoardToken, options: TransportOptions = {}): Connection {
  const local = openLocalCopy(store.doc, token.roomId)
  keepStorage(store.doc)
  const net = joinBoardRoom(store.doc, token, options)
  const presence = createPresence(net.room, store.me)
  return {
    ready: local.ready,
    onStorageFail: local.onFail,
    presence,
    peerCount: net.peerCount,
    onError: net.onError,
    async destroy() {
      presence.destroy()
      await net.destroy()
      await local.destroy()
    },
  }
}

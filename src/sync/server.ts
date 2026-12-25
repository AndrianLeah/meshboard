// The self-hosted transport: one WebSocket to the server (Hocuspocus), which keeps the board and
// checks who may open and edit it. Presence travels as Yjs awareness. The board still has its copy
// in this browser, so it opens at once and survives going offline.
import { HocuspocusProvider } from '@hocuspocus/provider'
import { SYNC_FORMAT } from '../core/schema.ts'
import { openLocalCopy } from './persistence.ts'
import { createAwarenessPresence } from './awareness.ts'
import type { Store } from '../core/store.ts'
import type { Connection } from './index.ts'
import type { RoomError } from './room.ts'

export type ServerStatus =
  | 'connecting'
  | 'connected'
  | 'offline'
  /** the server has no room for my changes: it stays disconnected */
  | 'too-large'

/** How the server closes the connection: the board is at its size limit, or one change is past the message limit. */
const TOO_LARGE = [4413, 1009]

export interface ServerConnectOptions {
  /** the WebSocket address of the server's /sync */
  url: string
}

/** A connection through a server also has a status. */
export interface ServerConnection extends Connection {
  status: () => ServerStatus
  onStatus: (fn: (status: ServerStatus) => void) => () => void
}

/** Connects a board to the server. */
export function connectServer(store: Store, boardId: string, { url }: ServerConnectOptions): ServerConnection {
  const local = openLocalCopy(store.doc, `s-${boardId}`)
  const errors = new Set<(error: RoomError) => void>()
  const statuses = new Set<(status: ServerStatus) => void>()
  let status: ServerStatus = 'connecting'
  const setStatus = (s: ServerStatus) => {
    if (s === status || status === 'too-large') return
    status = s
    statuses.forEach((fn) => fn(s))
  }

  const provider = new HocuspocusProvider({
    url: `${url}?v=${SYNC_FORMAT}`,
    name: boardId,
    document: store.doc,
    // the session cookie goes with the WebSocket; the server ignores this token
    token: 'session',
    onAuthenticationFailed: ({ reason }) =>
      errors.forEach((fn) => fn({ code: reason || 'forbidden', message: reason })),
    onSynced: () => setStatus('connected'),
    onClose({ event }) {
      if (!TOO_LARGE.includes(event?.code)) return
      // it would reconnect, send the same changes and be refused again, forever
      setStatus('too-large')
      provider.disconnect()
    },
    onStatus: ({ status: s }) =>
      setStatus(
        s === 'connected'
          ? provider.isSynced
            ? 'connected'
            : 'connecting'
          : s === 'connecting'
            ? 'connecting'
            : 'offline',
      ),
  })
  const presence = createAwarenessPresence(provider.awareness!, store.me)

  return {
    ready: local.ready,
    onStorageFail: local.onFail,
    presence,
    peerCount: () => presence.peers.size,
    onError(fn: (error: RoomError) => void) {
      errors.add(fn)
      return () => void errors.delete(fn)
    },
    status: () => status,
    onStatus(fn: (status: ServerStatus) => void) {
      statuses.add(fn)
      return () => void statuses.delete(fn)
    },
    async destroy() {
      presence.destroy()
      provider.destroy()
      await local.destroy()
    },
  }
}

/** Forgets every server board kept in this browser (signing out on a shared computer). */
export async function forgetLocalCopies(): Promise<void> {
  const list = (await indexedDB.databases?.()) ?? []
  await Promise.all(
    list
      .map((db) => db.name)
      .filter((name): name is string => Boolean(name?.startsWith('meshboard-s-')))
      .map(
        (name) =>
          new Promise<void>((resolve) => {
            const req = indexedDB.deleteDatabase(name)
            req.onsuccess = req.onerror = req.onblocked = () => resolve()
          }),
      ),
  )
}

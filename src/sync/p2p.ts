// Peer-to-peer transport. Trystero connects browsers directly over WebRTC, or through another
// peer when two can't connect; public Nostr relays are only used for peers to find each other,
// and they see a handshake encrypted with the token's secret, never the board's content.
import * as Y from 'yjs'
import { hash53 } from '../core/hash.ts'
import { SYNC_FORMAT } from '../core/schema.ts'
import { joinTrysteroRoom } from './room.ts'
import type { JoinRoom, RoomError, RoomLike } from './room.ts'

/** Peers on different formats don't meet: an app from before would read the board wrong. */
const APP_ID = `meshboard/v${SYNC_FORMAT}`
const REMOTE = Symbol('remote')
const FLUSH_MS = 30
const CONNECT_GRACE_MS = 5000
const CHECK_MS = 15_000

const toBytes = (data: unknown): Uint8Array | null => {
  if (data instanceof Uint8Array) return data
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return null
}

/**
 * A short fingerprint of everything `doc` holds, deletions included: two peers with the same one have
 * the same board (Yjs encodes a snapshot in a fixed order).
 */
const digest = (doc: Y.Doc): string => hash53(Y.encodeSnapshot(Y.snapshot(doc))).toString(36)

export interface TransportOptions {
  /** TURN servers for networks that block direct connections */
  turnConfig?: RTCIceServer[]
  /** replaces Trystero (the tests use an in-memory room) */
  joinRoom?: JoinRoom
  /** how long a peer we couldn't connect to directly has to be reached through another */
  connectGraceMs?: number
  /** how often peers check that they have the same board */
  checkMs?: number
}

export interface Transport {
  /** shared with presence */
  room: RoomLike
  peerCount: () => number
  onError: (fn: (error: RoomError) => void) => () => void
  destroy: () => Promise<void>
}

/** Joins the room of the token and keeps `doc` in sync with every peer in it. */
export function joinBoardRoom(
  doc: Y.Doc,
  { roomId, secret }: { roomId: string; secret: string },
  {
    turnConfig,
    joinRoom = joinTrysteroRoom,
    connectGraceMs = CONNECT_GRACE_MS,
    checkMs = CHECK_MS,
  }: TransportOptions = {},
): Transport {
  const errors = new Set<(error: RoomError) => void>()
  const room = joinRoom(
    {
      appId: APP_ID,
      password: secret,
      // optional TURN relays for networks that block direct connections, see ice.ts
      ...(turnConfig?.length ? { turnConfig } : {}),
    },
    roomId,
  )
  const updates = room.makeAction<Uint8Array>('upd')
  const vectors = room.makeAction<Uint8Array>('sv')
  const digests = room.makeAction<string>('dig')

  // local updates → every peer, merged and sent every FLUSH_MS
  let pending: Uint8Array[] = []
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    flushTimer = undefined
    if (!pending.length) return
    const merged = pending.length === 1 ? pending[0] : Y.mergeUpdates(pending)
    pending = []
    if (Object.keys(room.getPeers()).length) updates.send(merged).catch(() => {})
  }
  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE) return
    pending.push(update)
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS)
  }
  doc.on('update', onDocUpdate)

  updates.onMessage((data) => {
    const bytes = toBytes(data)
    if (!bytes) return
    try {
      Y.applyUpdate(doc, bytes, REMOTE)
    } catch (err) {
      console.warn('Invalid remote update', err)
    }
  })

  // when a peer joins, both sides swap state vectors and reply with exactly what the other lacks
  vectors.onMessage((data, { peerId }) => {
    const sv = toBytes(data)
    if (!sv) return
    try {
      updates.send(Y.encodeStateAsUpdate(doc, sv), { target: peerId }).catch(() => {})
    } catch (err) {
      console.warn('Invalid state vector', err)
    }
  })
  const askFor = (peerId: string) => void vectors.send(Y.encodeStateVector(doc), { target: peerId }).catch(() => {})
  room.onPeerJoin(({ peerId }) => askFor(peerId))

  // A message can still get lost (a connection that closes, a relay that changes), and Yjs holds back
  // every later edit of that person until the missing one arrives. So peers compare digests now and
  // then, and whoever finds a difference asks for what it lacks.
  digests.onMessage((data, { peerId }) => {
    if (typeof data === 'string' && data !== digest(doc)) askFor(peerId)
  })
  const checkTimer = setInterval(() => {
    if (Object.keys(room.getPeers()).length) digests.send(digest(doc)).catch(() => {})
  }, checkMs)

  // A peer we can't connect to directly may still be reached through another one (see room.ts), so
  // that failure is reported only if it lasts. With nobody else connected, there's no one to go
  // through: it's reported at once.
  const report = (err: RoomError) => errors.forEach((fn) => fn(err))
  const reachable = (peerId: string) => peerId in room.getPeers()
  const graceTimers = new Set<ReturnType<typeof setTimeout>>()
  room.onError((err) => {
    console.warn('[meshboard]', err.code, err.message)
    const { peerId } = err
    if (err.code !== 'peer-connect-failed' || !peerId) return report(err)
    if (reachable(peerId)) return
    if (!Object.keys(room.getPeers()).length) return report(err)
    const timer = setTimeout(() => {
      graceTimers.delete(timer)
      if (!reachable(peerId)) report(err)
    }, connectGraceMs)
    graceTimers.add(timer)
  })

  return {
    room,
    peerCount: () => Object.keys(room.getPeers()).length,
    onError(fn) {
      errors.add(fn)
      return () => errors.delete(fn)
    },
    async destroy() {
      clearTimeout(flushTimer)
      clearInterval(checkTimer)
      graceTimers.forEach(clearTimeout)
      flush()
      doc.off('update', onDocUpdate)
      await room.leave().catch(() => {})
    },
  }
}

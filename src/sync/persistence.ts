// The board's local copy in IndexedDB: it survives closing the tab and works offline. Browsers can
// fail to open or write it (a full disk, a broken profile): the board then goes on without it.
import { IndexeddbPersistence } from 'y-indexeddb'
import type * as Y from 'yjs'

/** How long to wait for the copy before opening the board without it: it still loads when it comes. */
const SLOW_MS = 5000

export interface LocalCopy {
  /** resolves once the stored copy is in `doc`, or there's no point in waiting for it */
  ready: Promise<void>
  /** calls `fn` once if the copy can't be opened or written (now or later) */
  onFail: (fn: () => void) => void
  destroy: () => Promise<void>
}

export function openLocalCopy(doc: Y.Doc, roomId: string): LocalCopy {
  const local = new IndexeddbPersistence(`meshboard-${roomId}`, doc)
  const listeners = new Set<() => void>()
  let failed = false
  let closing = false

  function fail() {
    if (failed || closing) return
    failed = true
    // a copy that missed a change couldn't take in the ones after it
    doc.off('update', local._storeUpdate)
    listeners.forEach((fn) => fn())
  }
  local._db.then((db) => {
    // a write that fails aborts its transaction, which is reported here too
    for (const event of ['abort', 'close', 'versionchange']) db.addEventListener(event, fail)
  }, fail)

  const onFail = (fn: () => void) => {
    if (failed) fn()
    else listeners.add(fn)
  }
  return {
    ready: new Promise((resolve) => {
      void local.whenSynced.then(() => resolve())
      onFail(resolve)
      setTimeout(resolve, SLOW_MS)
    }),
    onFail,
    async destroy() {
      closing = true
      await local.destroy().catch(() => {}) // it never opened
    },
  }
}

/** Asks the browser not to clear its boards when space runs out, at my first change to `doc`. */
export function keepStorage(doc: Y.Doc): void {
  const ask = (_update: Uint8Array, origin: unknown, _doc: Y.Doc, { local }: Y.Transaction) => {
    if (!local || origin !== null) return // not mine: a teammate's change, or the board being loaded
    doc.off('update', ask)
    navigator.storage?.persist?.().catch(() => {})
  }
  doc.on('update', ask)
}

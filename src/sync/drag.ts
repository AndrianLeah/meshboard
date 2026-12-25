// Drags in progress, shared through presence: teammates see an item move while it's dragged, and the
// board itself gets one change, on release.
import { MAX_SHARED } from '../core/preview.ts'
import type { Preview } from '../core/preview.ts'
import type { Store } from '../core/store.ts'
import type { Presence } from './presence.ts'

/**
 * How long a finished drag stays in my presence: the written change travels on its own, and if it
 * arrived second the item would jump back for a moment.
 */
const LINGER_MS = 250

/** Sends my drags and shows my teammates'. Returns the function that stops it. */
export function shareDrags(store: Store, presence: Pick<Presence, 'set' | 'onMove'>): () => void {
  let sharing = false
  let ending: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    sharing = false
    presence.set({ drag: undefined })
  }

  const offMine = store.onPreview((mine) => {
    if (!mine) return
    clearTimeout(ending)
    const drag = store.myPreview
    if (drag && Object.keys(drag).length <= MAX_SHARED) {
      sharing = true
      presence.set({ drag })
    } else if (sharing) ending = setTimeout(stop, LINGER_MS)
  })
  const offPeers = presence.onMove((peers) => {
    const drags = new Map<string, Preview>()
    for (const [key, peer] of peers) if (peer.drag) drags.set(key, peer.drag)
    store.setPeerPreviews(drags)
  })

  return () => {
    clearTimeout(ending)
    offMine()
    offPeers()
  }
}

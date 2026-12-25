// A drag before it's written: where items are while someone moves or resizes them. The shared document
// remembers every value it was ever given, so writing each pointer move would make a board grow with
// every drag. The place is shown here and to teammates (through presence), and written once, on release.
import { ID_MAX, isItemId } from './schema.ts'
import type { ArrowItem, Rect } from './types.ts'

export type Place = Partial<Rect & Pick<ArrowItem, 'x1' | 'y1' | 'x2' | 'y2' | 'from' | 'to'>>
/** item id → where it is for now */
export type Preview = Readonly<Record<string, Place>>

const NUMBERS = ['x', 'y', 'w', 'h', 'x1', 'y1', 'x2', 'y2'] as const
const IDS = ['from', 'to'] as const

/** Presence goes out up to 20 times a second: a drag of more items than this shows on release. */
export const MAX_SHARED = 50

/** The part of `raw` that says where an item is; null when there's none. */
function cleanPlace(raw: unknown): Place | null {
  if (!raw || typeof raw !== 'object') return null
  const from = raw as Record<string, unknown>
  const out: Place = {}
  for (const k of NUMBERS) {
    const v = from[k]
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  for (const k of IDS) {
    const v = from[k]
    if (typeof v === 'string' && v.length <= ID_MAX) out[k] = v
  }
  return Object.keys(out).length ? out : null
}

/** A preview with nothing in it but places (values get the schema's limits when an item is read). */
export function cleanPreview(raw: unknown, max = Infinity): Preview | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entries = Object.entries(raw)
  if (entries.length > max) return null
  const out: Record<string, Place> = {}
  for (const [id, value] of entries) {
    const place = isItemId(id) ? cleanPlace(value) : null
    if (place) out[id] = place
  }
  return Object.keys(out).length ? out : null
}

export const samePlace = (a: Place = {}, b: Place = {}): boolean =>
  NUMBERS.every((k) => a[k] === b[k]) && IDS.every((k) => a[k] === b[k])

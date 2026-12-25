// Sticky-note text auto-fit: the largest size (12–28 px) at which the text fits the note. Reading a
// size makes the browser lay the page out, so texts are measured together: a layout for each size
// tried, not for each note. Results are cached by text and box.
import { h } from '../ui/ds/index.ts'

const SIZES = [28, 26, 24, 22, 20, 18, 16, 15, 14, 13, 12]
const SMALLEST = SIZES[SIZES.length - 1]
const CACHE_MAX = 5000

export interface TextBox {
  text: string
  w: number
  h: number
}

const cache = new Map<string, number>()
const keyOf = (b: TextBox) => `${Math.round(b.w)}x${Math.round(b.h)}:${b.text}`

/** Measures boxes that aren't in the cache yet. */
function measure(boxes: ReadonlyMap<string, TextBox>) {
  let left = [...boxes].map(([key, box]) => {
    const el = h('div', { class: 'text-fit__text', text: box.text || 'M' })
    el.style.width = `${Math.max(1, box.w)}px`
    return { key, box, el }
  })
  const probe = h(
    'div',
    { class: 'text-fit', 'aria-hidden': 'true' },
    left.map((t) => t.el),
  )
  document.body.append(probe)
  for (const size of SIZES) {
    probe.style.fontSize = `${size}px`
    left = left.filter(({ key, box, el }) => {
      if (size > SMALLEST && (el.scrollHeight > box.h || el.scrollWidth > box.w + 1)) return true
      cache.set(key, size)
      return false
    })
    if (!left.length) break
  }
  probe.remove()
}

/** Font size in px for each text inside its w × h box (board units). */
export function fitTexts(boxes: readonly TextBox[]): number[] {
  if (cache.size > CACHE_MAX) cache.clear()
  const missing = new Map(boxes.map((b) => [keyOf(b), b] as const).filter(([key]) => !cache.has(key)))
  if (missing.size) measure(missing)
  return boxes.map((b) => cache.get(keyOf(b))!)
}

/** Forget measurements (after the font loads, for instance). */
export function resetTextFit() {
  cache.clear()
}

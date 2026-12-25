// The text box you type in on the board: plain text only. What a teammate types in the same item
// shows up while you type, and your caret stays by the same letters.
import { h, cls } from '../ui/ds/index.ts'
import { moveCaret, splice } from '../core/text.ts'

export interface TextEditorOptions {
  className: string
  label: string
  text: string
  /** you typed: the box showed `from` and now shows `to`. Returns the item's text with that in it. */
  onInput: (from: string, to: string) => string
  onKeyDown: (e: KeyboardEvent) => void
  onBlur: () => void
}

/** How to show the latest text in each box that is open. */
const sync = new WeakMap<Element, (text: string) => void>()

/** Shows `text`, the item's text by now, in an editor made here. */
export const syncTextEditor = (el: Element, text: string): void => sync.get(el)?.(text)

// a last line that's still empty only shows (and takes the caret) with one more line break after it
const shown = (text: string) => (text.endsWith('\n') ? `${text}\n` : text)
const read = (el: HTMLElement) => el.innerText.replace(/\n$/, '')

/** How many characters of the box come before a point in it (a <br> is a line break). */
function offsetOf(el: Element, node: Node, offset: number): number {
  const range = document.createRange()
  range.setStart(el, 0)
  range.setEnd(node, offset)
  const before = range.cloneContents()
  return before.textContent.length + before.querySelectorAll('br').length
}

/** Replaces what the box shows, with the selection moved by `move`. */
function show(el: HTMLElement, text: string, move: (caret: number) => number) {
  const sel = getSelection()
  const inside = sel?.anchorNode && sel.focusNode && el.contains(sel.anchorNode) && el.contains(sel.focusNode)
  const ends = inside
    ? [offsetOf(el, sel.anchorNode!, sel.anchorOffset), offsetOf(el, sel.focusNode!, sel.focusOffset)].map(move)
    : null
  el.textContent = shown(text)
  if (!ends) return
  const node = el.firstChild ?? el
  const [anchor, focus] = ends.map((n) => Math.max(0, Math.min(n, text.length)))
  sel!.setBaseAndExtent(node, anchor, node, focus)
}

export function createTextEditor({ className, label, text, onInput, onKeyDown, onBlur }: TextEditorOptions) {
  const el = h('div', {
    class: cls(className, 'is-editing'),
    role: 'textbox',
    'aria-label': label,
    'aria-multiline': 'true',
  })
  try {
    el.contentEditable = 'plaintext-only'
  } catch {
    el.contentEditable = 'true'
  }
  el.textContent = shown(text)

  /** what the box shows */
  let base = text
  /** the item's text by now */
  let latest = text
  // an accent or a Japanese word being composed: touching the box would break it off
  let composing = false
  function update() {
    if (composing || latest === base) return
    const change = splice(base, latest)
    base = latest
    show(el, latest, (caret) => moveCaret(caret, change))
  }
  sync.set(el, (now) => {
    latest = now
    update()
  })

  el.addEventListener('input', () => {
    const from = base
    base = read(el)
    latest = onInput(from, base)
    update()
  })
  el.addEventListener('compositionstart', () => void (composing = true))
  el.addEventListener('compositionend', () => {
    composing = false
    update()
  })
  el.addEventListener('keydown', onKeyDown)
  el.addEventListener('blur', onBlur)
  el.addEventListener('paste', (e) => {
    e.preventDefault()
    document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') || '')
  })
  return el
}

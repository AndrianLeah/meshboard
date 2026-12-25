// Text that several people type at once: what changed between two versions, and how one person's
// change applies on top of another's. Positions count UTF-16 units, as strings and Yjs do.

/** One change: at `at`, take `remove` characters away and put `insert` there. */
export interface Splice {
  at: number
  remove: number
  insert: string
}

const isHigh = (code: number) => code >= 0xd800 && code < 0xdc00
const isLow = (code: number) => code >= 0xdc00 && code < 0xe000

/** The smallest single change from `from` to `to`. It never cuts an emoji (a surrogate pair) in half. */
export function splice(from: string, to: string): Splice {
  const shorter = Math.min(from.length, to.length)
  let start = 0
  while (start < shorter && from.charCodeAt(start) === to.charCodeAt(start)) start++
  if (start < Math.max(from.length, to.length) && start > 0 && isHigh(from.charCodeAt(start - 1))) start--
  let end = 0
  while (end < shorter - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end++
  if (end > 0 && isLow(from.charCodeAt(from.length - end))) end--
  return { at: start, remove: from.length - start - end, insert: to.slice(start, to.length - end) }
}

/**
 * `mine` and `theirs` both start from the same text: the changes that apply `mine` once `theirs` is
 * in. Two when I removed text on both sides of what they typed. In the order to apply them.
 */
export function rebase(mine: Splice, theirs: Splice): Splice[] {
  const myEnd = mine.at + mine.remove
  const theirEnd = theirs.at + theirs.remove
  const after = {
    at: Math.max(mine.at, theirEnd) + theirs.insert.length - theirs.remove,
    remove: Math.max(0, myEnd - Math.max(mine.at, theirEnd)),
  }
  if (mine.at > theirs.at) return [{ ...after, insert: mine.insert }]
  const before = { at: mine.at, remove: Math.min(myEnd, theirs.at) - mine.at, insert: mine.insert }
  return after.remove ? [{ ...after, insert: '' }, before] : [before]
}

/** Where a caret at `caret` goes when `change` happens around it: it stays by the same letters. */
export function moveCaret(caret: number, change: Splice): number {
  if (caret <= change.at) return caret
  return Math.max(caret, change.at + change.remove) + change.insert.length - change.remove
}

/** At most `max` characters of `text`, without half an emoji at the end. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, isHigh(text.charCodeAt(max - 1)) ? max - 1 : max)
}

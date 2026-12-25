// Text typed by several people at once: finding what changed, and merging it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'

import { get } from './helpers/items.ts'
import { clip, moveCaret, rebase, splice } from '../src/core/text.ts'
import type { Splice } from '../src/core/text.ts'
import { createStore } from '../src/core/store.ts'
import type { Store } from '../src/core/store.ts'

const apply = (text: string, e: Splice) => text.slice(0, e.at) + e.insert + text.slice(e.at + e.remove)

/** Numbers that look random and are the same on every run. */
function numbers(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return (seed >> 8) % below
  }
}

test('splice finds the one change between two texts', () => {
  assert.deepEqual(splice('Ship on Friday', 'Ship it on Friday'), { at: 5, remove: 0, insert: 'it ' })
  assert.deepEqual(splice('abc', 'abc'), { at: 3, remove: 0, insert: '' })
  assert.deepEqual(splice('abc', ''), { at: 0, remove: 3, insert: '' })
  assert.deepEqual(splice('aa', 'aaa'), { at: 2, remove: 0, insert: 'a' })
})

test('an emoji is never cut in half', () => {
  // 😀 and 😁 share their first half, 😀 and 🨀 their second
  assert.deepEqual(splice('a😀b', 'a😁b'), { at: 1, remove: 2, insert: '😁' })
  assert.deepEqual(splice('\u{1F600}', '\u{1FA00}'), { at: 0, remove: 2, insert: '\u{1FA00}' })
  assert.equal(clip('ab😀', 3), 'ab')
  assert.equal(clip('ab😀', 4), 'ab😀')
})

test('rebase keeps what both people typed, whatever they changed', () => {
  const next = numbers(7)
  const edit = (base: string, letters: string): Splice => {
    const at = next(base.length + 1)
    return { at, remove: next(base.length - at + 1), insert: letters.slice(0, next(letters.length + 1)) }
  }
  for (let i = 0; i < 3000; i++) {
    const base = 'abcdefghij'.slice(0, next(11))
    const mine = edit(base, 'XYZ')
    const theirs = edit(base, '123')
    const merged = rebase(mine, theirs).reduce(apply, apply(base, theirs))
    const kept = [...base].filter((_, k) => ![mine, theirs].some((e) => k >= e.at && k < e.at + e.remove)).join('')
    const context = JSON.stringify({ base, mine, theirs, merged })
    assert.equal(merged.replace(/[^a-z]/g, ''), kept, context)
    assert.ok(merged.includes(mine.insert) && merged.includes(theirs.insert), context)
  }
})

test('the caret stays by the same letters when a teammate types', () => {
  const at = (from: string, to: string, caret: number) => moveCaret(caret, splice(from, to))
  assert.equal(at('hello', 'oh hello', 5), 8)
  assert.equal(at('hello', 'hello you', 2), 2)
  assert.equal(at('one two four', 'one four', 6), 4)
})

// ---------- on the board ----------

/** Two people on the same board, who see each other's changes when `sync` is called. */
function pair(start: string) {
  const anna = createStore({ id: 'anna', name: 'Anna' })
  const marco = createStore({ id: 'marco', name: 'Marco' })
  const id = anna.create({ type: 'note', x: 0, y: 0, text: start })
  const sync = () => {
    Y.applyUpdate(marco.doc, Y.encodeStateAsUpdate(anna.doc, Y.encodeStateVector(marco.doc)), 'net')
    Y.applyUpdate(anna.doc, Y.encodeStateAsUpdate(marco.doc, Y.encodeStateVector(anna.doc)), 'net')
  }
  sync()
  anna.stopCapturing()
  return { anna, marco, id, sync, text: (s: Store) => get(s, id, 'note').text }
}

test('two people typing in the same note both keep their words', () => {
  const { anna, marco, id, sync, text } = pair('Launch')
  anna.typeText(id, 'Launch', 'Launch on Friday')
  marco.typeText(id, 'Launch', 'Big Launch')
  sync()
  assert.equal(text(anna), 'Big Launch on Friday')
  assert.equal(text(marco), text(anna))
})

test('undo takes back only my words', () => {
  const { anna, marco, id, sync, text } = pair('Launch')
  anna.typeText(id, 'Launch', 'Launch on Friday')
  marco.typeText(id, 'Launch', 'Big Launch')
  sync()
  anna.undo()
  sync()
  assert.equal(text(marco), 'Big Launch')
  anna.redo()
  assert.equal(text(anna), 'Big Launch on Friday')
})

test("typing in an editor that hasn't shown the latest text yet still lands in the right place", () => {
  const { anna, marco, id, sync, text } = pair('one two')
  marco.typeText(id, 'one two', 'zero one two')
  sync()
  anna.typeText(id, 'one two', 'one and two')
  assert.equal(text(anna), 'zero one and two')
})

test('a deleted note comes back with its text', () => {
  const { anna, marco, id, sync, text } = pair('Launch')
  anna.typeText(id, 'Launch', 'Launch on Friday')
  anna.stopCapturing()
  anna.remove([id])
  sync()
  anna.undo()
  sync()
  assert.equal(text(marco), 'Launch on Friday')
})

/** A note as boards made before text could merge have it: the text is a plain value. */
function oldNote(store: Store, text: string): string {
  const id = store.create({ type: 'note', x: 0, y: 0 })
  store.items.get(id)!.set('text', text)
  return id
}

test('a note from an older board converts when it is edited, the same way for everyone', () => {
  const anna = createStore({ id: 'anna', name: 'Anna' })
  const marco = createStore({ id: 'marco', name: 'Marco' })
  const id = oldNote(anna, 'Launch')
  Y.applyUpdate(marco.doc, Y.encodeStateAsUpdate(anna.doc), 'net')
  assert.equal(get(marco, id, 'note').text, 'Launch', 'it reads as it is')
  anna.stopCapturing()

  // both start typing before hearing from each other
  anna.typeText(id, 'Launch', 'Launch on Friday')
  marco.typeText(id, 'Launch', 'Big Launch')
  Y.applyUpdate(marco.doc, Y.encodeStateAsUpdate(anna.doc), 'net')
  Y.applyUpdate(anna.doc, Y.encodeStateAsUpdate(marco.doc), 'net')
  assert.equal(get(anna, id, 'note').text, 'Big Launch on Friday')
  assert.equal(get(marco, id, 'note').text, 'Big Launch on Friday')
  anna.undo()
  assert.equal(get(anna, id, 'note').text, 'Big Launch', 'undo leaves the conversion alone')
})

test('text has a limit, and a file carries it as plain text', () => {
  const store = createStore({ id: 'me', name: 'Me' })
  const id = store.create({ type: 'text', x: 0, y: 0, text: 'a' })
  store.typeText(id, 'a', 'a'.repeat(6000))
  assert.equal(get(store, id, 'text').text.length, 5000)
  store.update({ [id]: { text: 'short' } })
  const [copy] = store.duplicate([id])
  assert.equal(get(store, copy, 'text').text, 'short')
  assert.equal(JSON.parse(JSON.stringify(store.snapshot([id])))[0].text, 'short')
})

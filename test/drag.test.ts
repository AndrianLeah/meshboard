// Drags in progress, shared through presence: teammates see an item move before it's written.
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'

import { get } from './helpers/items.ts'
import { createHub, joinFor, until, wait } from './helpers/fake-room.ts'
import { createStore } from '../src/core/store.ts'
import { createPresence } from '../src/sync/presence.ts'
import { shareDrags } from '../src/sync/drag.ts'
import type { JoinRoom } from '../src/sync/room.ts'

const token = { roomId: 'room-1', secret: 'secret-1' }

function join(t: TestContext, joinRoom: JoinRoom, name: string) {
  const store = createStore({ id: name, name })
  const net = joinFor(t, store.doc, token, { joinRoom })
  const presence = createPresence(net.room, store.me)
  const stop = shareDrags(store, presence)
  const leave = async () => {
    stop()
    presence.destroy()
    await net.destroy()
  }
  t.after(leave)
  return { store, presence, leave }
}

test('a teammate sees the drag live, without a jump when it is written', async (t) => {
  const { joinRoom } = createHub()
  const anna = join(t, joinRoom, 'anna')
  const marco = join(t, joinRoom, 'marco')
  const id = anna.store.create({ type: 'note', x: 0, y: 0 })
  await until(() => !!marco.store.get(id), 'the note')

  const seen: number[] = []
  marco.store.onPreview(() => seen.push(get(marco.store, id, 'note').x))
  marco.store.items.observeDeep(() => seen.push(get(marco.store, id, 'note').x))
  let writes = 0
  marco.store.doc.on('update', () => writes++)

  for (const x of [50, 100, 150]) {
    anna.store.preview({ [id]: { x } })
    await until(() => get(marco.store, id, 'note').x === x, `the note at ${x}`)
  }
  assert.equal(writes, 0, 'only presence so far')
  anna.store.preview({ [id]: { x: 200 } })
  anna.store.commitPreview()
  const drag = () => [...marco.presence.peers.values()][0].drag
  await until(() => marco.store.items.get(id)!.get('x') === 200 && !drag(), 'the drag to be written and over')
  assert.equal(writes, 1)
  assert.deepEqual(
    seen,
    [...seen].sort((a, b) => a - b),
    `never back to where it was: ${seen.join(' ')}`,
  )
})

test('a drag ends with whoever leaves in the middle of it', async (t) => {
  const { joinRoom } = createHub()
  const anna = join(t, joinRoom, 'anna')
  const marco = join(t, joinRoom, 'marco')
  const id = anna.store.create({ type: 'note', x: 0, y: 0 })
  await until(() => !!marco.store.get(id), 'the note')
  anna.store.preview({ [id]: { x: 90 } })
  await until(() => get(marco.store, id, 'note').x === 90, 'the drag')
  await anna.leave()
  await until(() => get(marco.store, id, 'note').x === 0, 'the note to go back')
})

test('a drag of very many items shows on release', async (t) => {
  const { joinRoom } = createHub()
  const anna = join(t, joinRoom, 'anna')
  const marco = join(t, joinRoom, 'marco')
  const ids = Array.from({ length: 60 }, () => anna.store.create({ type: 'note', x: 0, y: 0 }))
  await until(() => ids.every((id) => marco.store.get(id)), 'the notes')
  anna.store.preview(Object.fromEntries(ids.map((id) => [id, { x: 70 }])))
  await wait(80)
  assert.equal(get(marco.store, ids[0], 'note').x, 0)
  anna.store.commitPreview()
  await until(() => ids.every((id) => get(marco.store, id, 'note').x === 70), 'the notes to move')
})

test('what a peer calls a drag is cleaned: only places, of a few items', async () => {
  const { clean } = await import('../src/sync/presence.ts')
  const peer = clean({ uid: 'eve', name: 'Eve', drag: { a: { x: 1, y: 'NaN', text: 'hi' }, '': { x: 1 }, b: 7 } })
  assert.deepEqual(peer.drag, { a: { x: 1 } })
  const flood = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`i${i}`, { x: 1 }]))
  assert.equal(clean({ uid: 'eve', drag: flood }).drag, undefined)
  assert.equal(clean({ uid: 'eve', drag: [{ x: 1 }] }).drag, undefined)
})

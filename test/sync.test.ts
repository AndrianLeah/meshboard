// Sync over the peer-to-peer transport, with an in-memory room instead of the network.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createStore } from '../src/core/store.ts'
import type { Store } from '../src/core/store.ts'
import { get } from './helpers/items.ts'
import { createPresence } from '../src/sync/presence.ts'
import { createHub, joinFor, until, wait } from './helpers/fake-room.ts'
import type { JoinRoom, RoomError } from '../src/sync/room.ts'

const token = { roomId: 'room-1', secret: 'secret-1' }
const texts = (s: Store) =>
  s
    .all()
    .map((it) => (it.type === 'note' ? it.text : ''))
    .sort()

test('a late joiner catches up, then edits flow both ways', async (t) => {
  const { joinRoom } = createHub()
  const anna = createStore({ id: 'anna', name: 'Anna' })
  anna.create({ type: 'note', x: 0, y: 0, text: 'before Marco' })
  const a = joinFor(t, anna.doc, token, { joinRoom })

  const marco = createStore({ id: 'marco', name: 'Marco' })
  const m = joinFor(t, marco.doc, token, { joinRoom })
  await until(() => texts(marco).length === 1, 'the state vectors to bring Marco up to date')
  assert.deepEqual(texts(marco), ['before Marco'])

  const id = marco.create({ type: 'note', x: 300, y: 0, text: 'from Marco' })
  anna.create({ type: 'note', x: 600, y: 0, text: 'from Anna' })
  await until(() => texts(anna).length === 3 && texts(marco).length === 3, 'both edits')
  assert.deepEqual(texts(anna), ['before Marco', 'from Anna', 'from Marco'])
  assert.deepEqual(texts(marco), texts(anna))

  anna.toggleReaction(id, '🎉')
  marco.toggleReaction(id, '🎉')
  const party = () => Object.keys(get(marco, id, 'note').reactions['🎉'] ?? {}).sort()
  await until(() => party().length === 2, 'both reactions')
  assert.deepEqual(party(), ['anna', 'marco'])
  assert.equal(a.peerCount(), 1)

  await m.destroy()
  await until(() => a.peerCount() === 0, 'Marco to be gone')
})

test('without the secret nothing is shared', async (t) => {
  const { joinRoom } = createHub()
  const anna = createStore({ id: 'anna', name: 'Anna' })
  anna.create({ type: 'note', x: 0, y: 0, text: 'private' })
  joinFor(t, anna.doc, token, { joinRoom })
  const eve = createStore({ id: 'eve', name: 'Eve' })
  joinFor(t, eve.doc, { ...token, secret: 'guess' }, { joinRoom })
  await wait(50)
  assert.equal(eve.all().length, 0)
})

test('a burst of edits travels as one merged update', async (t) => {
  const { joinRoom } = createHub()
  const anna = createStore({ id: 'anna', name: 'Anna' })
  const marco = createStore({ id: 'marco', name: 'Marco' })
  joinFor(t, anna.doc, token, { joinRoom })
  joinFor(t, marco.doc, token, { joinRoom })
  await wait(30)
  let received = 0
  marco.doc.on('update', () => received++)
  const id = anna.create({ type: 'note', x: 0, y: 0 })
  for (let x = 1; x <= 20; x++) anna.update({ [id]: { x } })
  await until(() => received > 0, 'the edits')
  await wait(80) // and nothing after them
  assert.equal(get(marco, id, 'note').x, 20)
  assert.equal(received, 1, '21 local transactions, one message')
})

test('presence: names and cursors arrive, and leave with the peer', async () => {
  const { joinRoom } = createHub()
  const ra = joinRoom({ appId: 'test', password: 's' }, 'r')
  const rb = joinRoom({ appId: 'test', password: 's' }, 'r')
  const anna = createPresence(ra, { id: 'anna', name: 'Anna' })
  const marco = createPresence(rb, { id: 'marco', name: 'Marco' })
  let joins = 0
  anna.onPeers(() => joins++)
  marco.set({ x: 10.5, y: 20, name: 'Marco R.' })
  await wait(100)
  const [seen] = [...anna.peers.values()]
  assert.deepEqual(seen, { uid: 'marco', name: 'Marco R.', x: 10.5, y: 20 })
  assert.ok(joins >= 1)
  await rb.leave()
  await wait(10)
  assert.equal(anna.peers.size, 0)
  anna.destroy()
  marco.destroy()
})

test('a failed direct connection is reported only while the peer is out of reach', async (t) => {
  // the room reports connection errors we raise, and also reaches the peers in `relayed`
  const { joinRoom } = createHub()
  let raise: (err: RoomError) => void = () => {}
  const relayed = new Set<string>()
  const withErrors: JoinRoom = (config, roomId) => {
    const room = joinRoom(config, roomId)
    return {
      ...room,
      getPeers: () => ({ ...room.getPeers(), ...Object.fromEntries([...relayed].map((id) => [id, {}])) }),
      onError: (fn) => void (raise = fn),
    }
  }
  const failed = (peerId: string): RoomError => ({ code: 'peer-connect-failed', message: '', peerId })

  const a = joinFor(t, createStore({ id: 'anna', name: 'Anna' }).doc, token, {
    joinRoom: withErrors,
    connectGraceMs: 20,
  })
  const seen: string[] = []
  a.onError((err) => seen.push(err.peerId ?? err.code))

  raise(failed('alone')) // nobody to go through: at once
  assert.deepEqual(seen, ['alone'])

  joinFor(t, createStore({ id: 'marco', name: 'Marco' }).doc, token, { joinRoom })
  await until(() => a.peerCount() === 1, 'Marco')
  relayed.add('giulia')
  raise(failed('giulia')) // already reached through Marco
  raise(failed('luca')) // reached a moment later
  raise(failed('eve')) // never reached
  raise({ code: 'relay-failed', message: '' }) // not about a peer: at once
  relayed.add('luca')
  assert.deepEqual(seen, ['alone', 'relay-failed'])
  await until(() => seen.length > 2, 'the report about Eve')
  assert.deepEqual(seen, ['alone', 'relay-failed', 'eve'])

  raise(failed('zoe'))
  await a.destroy() // a pending report goes with the board
  await wait(40)
  assert.deepEqual(seen, ['alone', 'relay-failed', 'eve'])
})

/** A room that loses the next `lose` board updates this peer sends. */
function lossy(joinRoom: JoinRoom) {
  const state = { lose: 0, sent: [] as string[] }
  const room: JoinRoom = (config, roomId) => {
    const inner = joinRoom(config, roomId)
    return {
      ...inner,
      makeAction<T>(name: string) {
        const action = inner.makeAction<T>(name)
        return {
          onMessage: action.onMessage,
          async send(data: T, options?: { target?: string }) {
            state.sent.push(name)
            if (name === 'upd' && state.lose > 0) {
              state.lose--
              throw new Error('channel closed')
            }
            return action.send(data, options)
          },
        }
      },
    }
  }
  return { room, state }
}

test('a lost message is made up for: an edit, and a deletion with nothing after it', async (t) => {
  const { joinRoom } = createHub()
  const { room, state } = lossy(joinRoom)
  const anna = createStore({ id: 'anna', name: 'Anna' })
  const marco = createStore({ id: 'marco', name: 'Marco' })
  joinFor(t, anna.doc, token, { joinRoom: room, checkMs: 60 })
  joinFor(t, marco.doc, token, { joinRoom, checkMs: 60 })
  const one = anna.create({ type: 'note', x: 0, y: 0, text: 'one' })
  await until(() => texts(marco).length === 1, 'the first note')

  state.lose = 1
  anna.create({ type: 'note', x: 0, y: 0, text: 'two' })
  await until(() => state.lose === 0, 'the message to get lost')
  anna.create({ type: 'note', x: 0, y: 0, text: 'three' })
  await until(() => texts(marco).length === 3, 'the lost edit and the one after it')
  assert.deepEqual(texts(marco), ['one', 'three', 'two'])

  state.lose = 1
  anna.remove([one])
  await until(() => state.lose === 0 && texts(marco).length === 2, 'the lost deletion')
  assert.deepEqual(texts(marco), ['three', 'two'])
})

test('boards that agree only exchange their digests', async (t) => {
  const { joinRoom } = createHub()
  const { room, state } = lossy(joinRoom)
  const anna = createStore({ id: 'anna', name: 'Anna' })
  const marco = createStore({ id: 'marco', name: 'Marco' })
  joinFor(t, anna.doc, token, { joinRoom: room, checkMs: 40 })
  joinFor(t, marco.doc, token, { joinRoom, checkMs: 40 })
  const id = anna.create({ type: 'note', x: 0, y: 0, text: 'one' })
  marco.create({ type: 'note', x: 0, y: 0, text: 'two' })
  anna.remove([id])
  await until(() => [anna, marco].every((s) => texts(s).join() === 'two'), 'the boards to agree')
  await wait(150) // answers still on their way
  state.sent.length = 0
  await wait(200)
  assert.deepEqual([...new Set(state.sent)], ['dig'])
})

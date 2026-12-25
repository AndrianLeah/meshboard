// Dragging on a real store, with a minimal stand-in for the canvas: what reaches the shared document.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { get } from './helpers/items.ts'
import { createStore } from '../src/core/store.ts'
import { createSelectTool } from '../src/board/tools/select.ts'
import type { Hit, ToolContext } from '../src/board/tools/index.ts'
import type { Item, Point } from '../src/core/types.ts'

function setup() {
  const store = createStore({ id: 'me', name: 'Me' })
  let selected: string[] = []
  let under: Item | null = null
  const ctx = {
    store,
    view: { scale: 1, visibleRect: () => ({ x: -5000, y: -5000, w: 10000, h: 10000 }) },
    getItem: (id: string) => store.get(id) || undefined,
    list: () => store.all(),
    selection: {
      ids: () => selected,
      items: () => selected.map(store.get).filter((it): it is Item => it !== null),
      has: (id: string) => selected.includes(id),
      set: (ids: readonly string[]) => void (selected = [...ids]),
      clear: () => void (selected = []),
    },
    overlay() {},
    withContents: (ids: readonly string[]) => [...ids],
    itemAt: () => under,
    px: (n: number) => n,
    textHeight: () => 64,
  } as unknown as ToolContext
  const tool = createSelectTool(ctx)
  const event = (extra: Partial<PointerEvent> = {}) => ({ clientX: 0, clientY: 0, ...extra }) as PointerEvent
  let writes = 0
  store.doc.on('update', () => writes++)
  return {
    store,
    ctx,
    event,
    point: (item: Item | null) => void (under = item),
    writes: () => writes,
    reset: () => void (writes = 0),
    press: (hit: Hit, p: Point, e = event()) => tool.down(e, p, hit),
  }
}

const item = (s: ReturnType<typeof setup>, id: string): Hit => ({ kind: 'item', item: get(s.store, id) })

test('a drag is written once, on release', () => {
  const s = setup()
  const id = s.store.create({ type: 'note', x: 0, y: 0 })
  s.reset()
  const g = s.press(item(s, id), { x: 10, y: 10 })!
  for (let i = 1; i <= 60; i++) g.move!(s.event(), { x: 10 + i, y: 10 + i })
  assert.deepEqual([get(s.store, id, 'note').x, s.writes()], [60, 0], 'it moves on screen, nothing is written')
  g.up!(s.event(), { x: 70, y: 70 })
  assert.deepEqual([get(s.store, id, 'note').x, s.writes()], [60, 1])
})

test('a cancelled drag (a second finger, a lost pointer) puts the item back', () => {
  const s = setup()
  const id = s.store.create({ type: 'note', x: 0, y: 0 })
  const g = s.press(item(s, id), { x: 10, y: 10 })!
  g.move!(s.event(), { x: 200, y: 10 })
  g.cancel!()
  assert.equal(get(s.store, id, 'note').x, 0)
})

test('⌥-drag leaves the original and undoes in one step; cancelled, it leaves no copy', () => {
  const s = setup()
  const id = s.store.create({ type: 'note', x: 0, y: 0 })
  s.store.stopCapturing()
  const alt = s.event({ altKey: true })
  const g = s.press(item(s, id), { x: 0, y: 0 }, alt)!
  g.move!(alt, { x: 400, y: 0 })
  g.up!(alt, { x: 400, y: 0 })
  assert.deepEqual(
    s.store.all().map((it) => (it.type === 'note' ? it.x : null)),
    [0, 400],
  )
  s.store.undo()
  assert.equal(s.store.all().length, 1)

  s.ctx.selection.set([id])
  const h = s.press(item(s, id), { x: 0, y: 0 }, alt)!
  h.move!(alt, { x: 400, y: 0 })
  h.cancel!()
  assert.equal(s.store.all().length, 1)
})

test('resizing and moving a connector end are written once too', () => {
  const s = setup()
  const note = s.store.create({ type: 'note', x: 0, y: 0, w: 200, h: 200 })
  const text = s.store.create({ type: 'text', x: 0, y: 400, w: 280, h: 40, text: 'long' })
  const arrow = s.store.create({ type: 'arrow', x1: 500, y1: 500, x2: 600, y2: 600 })

  s.ctx.selection.set([note])
  s.reset()
  const r = s.press({ kind: 'handle', value: 'se' }, { x: 200, y: 200 })!
  for (let i = 1; i <= 30; i++) r.move!(s.event(), { x: 200 + i, y: 200 + i })
  r.up!(s.event(), { x: 230, y: 230 })
  assert.deepEqual([get(s.store, note, 'note').w, s.writes()], [230, 1])

  s.ctx.selection.set([text])
  s.reset()
  const t = s.press({ kind: 'handle', value: 'e' }, { x: 280, y: 420 })!
  t.move!(s.event(), { x: 120, y: 420 })
  t.move!(s.event(), { x: 100, y: 420 })
  t.up!(s.event(), { x: 100, y: 420 })
  assert.deepEqual([get(s.store, text, 'text').w, get(s.store, text, 'text').h], [100, 64], 'as tall as its text')
  assert.equal(s.writes(), 1)

  s.ctx.selection.set([arrow])
  s.reset()
  const e = s.press({ kind: 'end', value: 'end' }, { x: 600, y: 600 })!
  for (let i = 1; i <= 30; i++) e.move!(s.event(), { x: 600 - i, y: 600 })
  s.point(get(s.store, note))
  e.move!(s.event(), { x: 100, y: 100 })
  e.up!(s.event(), { x: 100, y: 100 })
  assert.deepEqual([get(s.store, arrow, 'arrow').to, s.writes()], [note, 1])
})

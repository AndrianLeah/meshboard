// Copy, cut and paste: the board's items and pictures, through the system clipboard.
import { encodeClipboard } from '../../core/clipboard.ts'
import { UPLOAD_TYPES } from '../../core/images.ts'
import { copyText } from '../../lib/files.ts'
import type { Board } from '../../board/board.ts'
import type { Item } from '../../core/types.ts'
import type { BoardImages } from './images.ts'

const isTyping = (t: Element | null) => Boolean(t?.closest('input, textarea, select, [contenteditable]'))

export function createClipboard({ board, images, readOnly }: { board: Board; images: BoardImages; readOnly: boolean }) {
  /** the last copied items, for when the system clipboard can't be read */
  let memory: Item[] | null = null

  // ---------- from menus and buttons ----------

  async function copy() {
    const items = board.copySelection()
    if (!items.length) return
    memory = items
    const { text, html } = encodeClipboard(items)
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ])
    } catch {
      await copyText(text)
    }
  }

  async function cut() {
    await copy()
    board.deleteSelection()
  }

  async function paste() {
    try {
      const [entry] = await navigator.clipboard.read()
      const picture = entry.types.find((t) => UPLOAD_TYPES.includes(t))
      if (picture && !readOnly) {
        const blob = await entry.getType(picture)
        return void images.upload([new File([blob], 'pasted-image', { type: picture })])
      }
      const read = async (type: string) => (entry.types.includes(type) ? (await entry.getType(type)).text() : '')
      const text = await read('text/plain')
      if (images.addFromText(text)) return
      if (board.paste({ html: await read('text/html'), text })) return
    } catch {
      /* no permission: fall back to what was copied here */
    }
    if (memory) board.paste({ items: memory })
  }

  // ---------- from the keyboard (⌘C, ⌘X, ⌘V) ----------

  function onCopy(e: ClipboardEvent, cutting = false) {
    if (isTyping(document.activeElement) || !board.selection().length || !e.clipboardData) return
    const items = board.copySelection()
    const { text, html } = encodeClipboard(items)
    e.clipboardData.setData('text/plain', text)
    e.clipboardData.setData('text/html', html)
    e.preventDefault()
    memory = items
    if (cutting) board.deleteSelection()
  }
  const onCut = (e: ClipboardEvent) => onCopy(e, true)
  function onPaste(e: ClipboardEvent) {
    if (isTyping(document.activeElement) || !e.clipboardData) return
    e.preventDefault()
    if (readOnly) return
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (files.length) return void images.upload(files)
    const html = e.clipboardData.getData('text/html')
    const text = e.clipboardData.getData('text/plain')
    if (images.addFromText(text)) return
    if (!board.paste({ html, text }) && memory) board.paste({ items: memory })
  }
  document.addEventListener('copy', onCopy)
  document.addEventListener('cut', onCut)
  document.addEventListener('paste', onPaste)

  return {
    copy,
    cut,
    paste,
    destroy() {
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('cut', onCut)
      document.removeEventListener('paste', onPaste)
    },
  }
}

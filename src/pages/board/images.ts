// Pictures on the board: from an address, or from files through the upload endpoint; typed, picked,
// pasted or dropped.
import { h, promptText, toast } from '../../ui/ds/index.ts'
import { measureImage, uploadImage } from '../../app/images.ts'
import { UPLOAD_TYPES, fitImage, imageUrls, isAllowedImage } from '../../core/images.ts'
import type { ImageSettings, UploadedImage } from '../../core/images.ts'
import { imageSrc } from '../../core/schema.ts'
import { errorMessage } from '../../lib/files.ts'
import type { Board } from '../../board/board.ts'
import type { Store } from '../../core/store.ts'
import type { Point } from '../../core/types.ts'

export interface ImagesOptions {
  board: Board
  store: Store
  /** the board's canvas, where pictures can be dropped */
  canvas: HTMLElement
  /** where pictures may come from, and where files are uploaded */
  settings: ImageSettings
  readOnly: boolean
}

export type BoardImages = ReturnType<typeof createImages>

export function createImages({ board, store, canvas, settings, readOnly }: ImagesOptions) {
  /** Puts pictures side by side around `at`, each at its own proportions. */
  async function add(list: readonly UploadedImage[], at = board.pastePoint()) {
    const shown = list.filter((img) => isAllowedImage(img.src, settings))
    if (shown.length < list.length)
      toast(
        settings.origins.length
          ? `Images can only come from ${settings.origins.map((o) => new URL(o).host).join(', ')}.`
          : 'Images need an https address.',
        { tone: 'danger' },
      )
    if (!shown.length) return
    const sized = await Promise.all(
      shown.map(async (img) => {
        const size = img.w && img.h ? img : await measureImage(img.src)
        return { src: img.src, ...fitImage(size.w, size.h) }
      }),
    )
    const gap = 24
    const total = sized.reduce((sum, s) => sum + s.w, 0) + gap * (sized.length - 1)
    let x = at.x - total / 2
    store.stopCapturing()
    const ids = sized.map((s) => {
      const id = store.create({
        type: 'image',
        x: Math.round(x),
        y: Math.round(at.y - s.h / 2),
        w: s.w,
        h: s.h,
        src: s.src,
        alt: '',
      })
      x += s.w + gap
      return id
    })
    store.stopCapturing()
    board.renderNow()
    board.select(ids)
  }

  /** Sends files to the upload endpoint, then puts what it answered on the board. */
  async function upload(files: readonly File[], at = board.pastePoint()) {
    if (readOnly) return
    if (!settings.upload) {
      toast("Images can't be uploaded here: paste an image's https address instead.", { tone: 'danger' })
      return
    }
    const endpoint = settings.upload
    const pictures = files.filter((f) => UPLOAD_TYPES.includes(f.type)).slice(0, 10)
    if (!pictures.length) {
      toast('Only PNG, JPEG, GIF, WebP and AVIF images can be added.', { tone: 'danger' })
      return
    }
    toast(pictures.length > 1 ? `Uploading ${pictures.length} images…` : 'Uploading the image…')
    const results = await Promise.allSettled(pictures.map((f) => uploadImage(f, endpoint)))
    const done = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed) toast(errorMessage(failed.reason), { tone: 'danger', timeout: 8000 })
    if (done.length) await add(done, at)
  }

  /** Pasted or dropped text: image addresses become images. True when it was handled here. */
  function addFromText(text: string, at?: Point): boolean {
    const urls = imageUrls(text)
    if (!urls || readOnly) return false
    void add(
      urls.map((src) => ({ src })),
      at,
    )
    return true
  }

  /** The Image tool: picks files where they can be uploaded, asks for an address elsewhere. */
  async function insert() {
    if (settings.upload) {
      const picker = h('input', { type: 'file', accept: UPLOAD_TYPES.join(','), multiple: true, hidden: true })
      picker.addEventListener('change', () => {
        const files = [...(picker.files ?? [])]
        picker.remove()
        if (files.length) void upload(files)
      })
      canvas.after(picker)
      picker.click()
      return
    }
    const address = await promptText({
      title: 'Add an image',
      label: 'Image address (https)',
      confirm: 'Add',
      maxlength: 2048,
    })
    if (!address) return
    const src = imageSrc(address)
    if (!src) return toast('That isn’t an https address.', { tone: 'danger' })
    await add([{ src }])
  }

  // ---------- dropping pictures (files, or an image dragged from another page) where they should go ----------

  function onDragOver(e: DragEvent) {
    const kinds = [...(e.dataTransfer?.types ?? [])]
    if (readOnly || !(kinds.includes('Files') || kinds.includes('text/uri-list'))) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  }
  function onDrop(e: DragEvent) {
    if (readOnly || !e.dataTransfer) return
    e.preventDefault()
    const at = board.view.toWorld(e.clientX, e.clientY)
    const files = [...e.dataTransfer.files]
    if (files.length) return void upload(files, at)
    const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
    const lines = text.split(/\r?\n/).filter((l) => !l.startsWith('#'))
    if (!addFromText(lines.join('\n'), at)) toast('Only pictures can be dropped on the board.', { tone: 'danger' })
  }
  canvas.addEventListener('dragover', onDragOver)
  canvas.addEventListener('drop', onDrop)

  return {
    upload,
    addFromText,
    insert,
    destroy() {
      canvas.removeEventListener('dragover', onDragOver)
      canvas.removeEventListener('drop', onDrop)
    },
  }
}

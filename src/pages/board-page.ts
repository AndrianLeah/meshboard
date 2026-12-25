// The board screen: the canvas plus its chrome (top bars, tools, history, zoom, context bar),
// the commands behind every button and key, files and presence. Pictures, the clipboard and what's
// said about the connection are in board/.
import { h, toast, promptText, closePopover } from '../ui/ds/index.ts'
import { createStore } from '../core/store.ts'
import { exportBoard, importBoard } from '../core/transfer.ts'
import { connect } from '../sync/index.ts'
import { connectServer } from '../sync/server.ts'
import { openShareDialog } from '../ui/share-dialog.ts'
import type { BoardSummary } from '../hosted/api.ts'
import { turnServers } from '../sync/ice.ts'
import { shareDrags } from '../sync/drag.ts'
import { createBoard } from '../board/board.ts'
import { createCommands, bindKeyboard } from '../commands/registry.ts'
import { createToolbar } from '../ui/toolbar.ts'
import { openShapesFlyout } from '../ui/flyouts.ts'
import { createHistory } from '../ui/history.ts'
import { createZoomControls } from '../ui/zoom-controls.ts'
import { createTopbar } from '../ui/topbar.ts'
import { createContextBar } from '../ui/context-bar.ts'
import { openContextMenu } from '../ui/context-menu.ts'
import { openShortcutsDialog } from '../ui/shortcuts-dialog.ts'
import { openEmojiPicker } from '../ui/emoji-picker/emoji-picker.ts'
import { setUserName, shareUrl, touchRecent } from '../core/identity.ts'
import { readJsonFile, downloadJson, slug, copyText, errorMessage } from '../lib/files.ts'
import { canInstall, promptInstall } from '../app/pwa.ts'
import { NO_UPLOADS, isAllowedImage } from '../core/images.ts'
import type { ImageSettings } from '../core/images.ts'
import type * as Y from 'yjs'
import type { BoardExport, BoardToken, User } from '../core/types.ts'
import { createClipboard } from './board/clipboard.ts'
import { showPeers, showServer } from './board/connection-status.ts'
import { createImages } from './board/images.ts'

const phone = window.matchMedia('(max-width: 640px)')

/** The chrome around the canvas. */
interface Chrome {
  topbar: ReturnType<typeof createTopbar>
  toolbar: ReturnType<typeof createToolbar>
  history: ReturnType<typeof createHistory>
  zoom: ReturnType<typeof createZoomControls>
  contextBar: ReturnType<typeof createContextBar>
}

/** A board on a self-hosted server. */
export interface HostedBoard {
  board: BoardSummary
  /** the WebSocket address of the server's /sync */
  wsUrl: string
  /** shown as "Everyone at …" in the share dialog */
  orgName: string
  /** the viewer's groups, to share with one of them */
  groups: readonly string[]
  /** AUTH=none: changes the name you signed in with */
  renameSelf?: (name: string) => Promise<void>
  /** the session ended while the board was open */
  onSignedOut?: () => void
  /** asks the server whether the session is still valid */
  checkSession?: () => Promise<boolean>
}

export type BoardTarget = { token: BoardToken } | { hosted: HostedBoard }

export interface OpenBoardOptions {
  /** an export to load into a freshly created board */
  initialData?: BoardExport | null
  /** created here just now: nobody else has it yet */
  isNew?: boolean
  goHome?: () => void
  /** where pictures may come from, and where files are uploaded */
  images?: ImageSettings
}

/** Opens a board inside `root`: peer to peer from its token, or from a self-hosted server. */
export async function openBoard(
  root: HTMLElement,
  target: BoardTarget,
  user: User,
  { initialData = null, isNew = false, goHome, images: imageSettings = NO_UPLOADS }: OpenBoardOptions = {},
): Promise<{ close: () => Promise<void> }> {
  const me = { id: user.id, name: user.name }
  const store = createStore(me)
  const hosted = 'hosted' in target ? target.hosted : null
  const token = 'token' in target ? target.token : null
  const serverSync = hosted ? connectServer(store, hosted.board.id, { url: hosted.wsUrl }) : null
  const sync = serverSync ?? connect(store, token!, { turnConfig: await turnServers() })
  /** viewers can look, not change */
  const readOnly = hosted?.board.role === 'viewer'

  const canvas = h('div', { class: 'board-page__canvas' })
  const page = h('div', { class: 'board-page' }, canvas)
  root.replaceChildren(page)

  let busy = false
  let built: Chrome | null = null // the board talks to the chrome once it exists

  const board = createBoard(canvas, store, {
    onSelectionChange: (items) => built?.contextBar.update({ items, busy }),
    onToolChange: (tool) => built?.toolbar.update(tool),
    onViewChange(view) {
      built?.zoom.update(view)
      built?.contextBar.place()
    },
    onBusyChange(on) {
      busy = on
      built?.contextBar.update({ busy })
    },
    onPointer: (p) => sync.presence.set(p ? { x: Math.round(p.x), y: Math.round(p.y) } : { x: null, y: null }),
    onContextMenu: (point) => openContextMenu(point, { commands, board }),
    onAddReaction: (id, anchor) => openReactionPicker(id, anchor),
    canShowImage: (src) => isAllowedImage(src, imageSettings),
  })

  const images = createImages({ board, store, canvas, settings: imageSettings, readOnly })
  const clipboard = createClipboard({ board, images, readOnly })

  // ---------- page actions ----------

  function openReactionPicker(id: string, anchor?: Element) {
    const node = board.nodeOf(id)
    const at = anchor || node?.querySelector('[data-add-reaction]') || node
    if (!at) return
    openEmojiPicker(at, {
      onPick(emoji) {
        // picking an emoji you already used leaves it in place
        const it = store.get(id)
        if (it?.type === 'note' && !it.reactions[emoji]?.[me.id]) board.toggleReaction(id, emoji)
      },
    })
  }

  async function share() {
    if (hosted) {
      openShareDialog(hosted.board, { orgName: hosted.orgName, groups: hosted.groups, meId: me.id })
      return
    }
    const url = shareUrl(token!.token)
    if (await copyText(url)) toast('Link copied. Anyone who has it can join and edit this board.')
    else window.prompt('Copy this link and send it to your teammates:', url)
  }

  function exportFile() {
    const data = exportBoard(store)
    downloadJson(data, `meshboard-${slug(data.title ?? '')}-${new Date().toISOString().slice(0, 10)}.json`)
    toast(`Exported ${data.items.length} items.`)
  }

  function importFile() {
    const picker = h('input', { type: 'file', accept: '.json,application/json', hidden: true })
    picker.addEventListener('change', async () => {
      const file = picker.files?.[0]
      picker.remove()
      if (!file) return
      try {
        const ids = importBoard(store, await readJsonFile(file))
        board.renderNow()
        board.select(ids)
        board.fitSelection()
        toast(`Imported ${ids.length} items. ${commands.shortcut('undo')} to undo.`)
      } catch (err) {
        toast(errorMessage(err, 'Import failed.'), { tone: 'danger' })
      }
    })
    page.append(picker)
    picker.click()
  }

  async function rename() {
    if (hosted && !hosted.renameSelf) {
      toast('Your name comes from how you signed in.')
      return
    }
    const name = await promptText({ title: 'Your name', label: 'How teammates see you', value: me.name, maxlength: 40 })
    if (!name) return
    if (hosted?.renameSelf) {
      try {
        await hosted.renameSelf(name)
      } catch (err) {
        toast(errorMessage(err), { tone: 'danger' })
        return
      }
      me.name = name
    } else me.name = setUserName(name).name
    store.registerUser(me.id, me.name)
    sync.presence.set({ name: me.name })
    renderPeople()
    board.render()
  }

  const commands = createCommands({
    board,
    store,
    readOnly: () => readOnly,
    ui: {
      openShapes: () =>
        void openShapesFlyout(chrome.toolbar.shapesButton, { commands, placement: phone.matches ? 'top' : 'right' }),
      openReactionPicker: (id) => openReactionPicker(id),
      openShortcuts: () => void openShortcutsDialog(),
      copy: clipboard.copy,
      cut: clipboard.cut,
      paste: clipboard.paste,
      share,
      exportBoard: exportFile,
      importBoard: importFile,
      rename,
      install: () => void promptInstall(),
      canInstall,
      goHome: () => goHome?.(),
      insertImage: () => void images.insert(),
    },
  })

  // ---------- chrome ----------

  const placement = phone.matches ? 'top' : 'right'
  const chrome: Chrome = {
    topbar: createTopbar({ commands, onTitle: (t) => store.setTitle(t) }),
    toolbar: createToolbar({ commands, placement, compact: phone.matches }),
    history: createHistory({ commands, store, placement }),
    zoom: createZoomControls({ commands, board }),
    contextBar: createContextBar({
      commands,
      board,
      topInset: () => chrome.topbar.root.getBoundingClientRect().bottom,
    }),
  }
  built = chrome
  if (readOnly) {
    board.setReadOnly(true)
    chrome.topbar.setReadOnly()
    page.append(chrome.topbar.root, chrome.zoom.root)
  } else
    page.append(chrome.topbar.root, chrome.toolbar.root, chrome.history.root, chrome.zoom.root, chrome.contextBar.root)
  chrome.toolbar.update(board.tool)
  chrome.zoom.update({ s: board.view.scale })

  const unbindKeys = bindKeyboard(commands)
  const offHistory = store.onHistoryChange(() => chrome.history.update())

  // ---------- title and people ----------

  function syncTitle() {
    const t = store.getTitle()
    chrome.topbar.setTitle(t)
    document.title = `${t} · Meshboard`
    if (token) touchRecent(token.token, t)
  }
  store.meta.observe(syncTitle)

  function renderPeople() {
    const people = new Map([[me.id, me.name]])
    for (const p of sync.presence.peers.values()) if (p.uid && !people.has(p.uid)) people.set(p.uid, p.name)
    chrome.topbar.setPeople(people, me.id)
  }
  const offPeers = sync.presence.onPeers(renderPeople)
  const offMove = sync.presence.onMove((peers) => board.setCursors(peers))
  const offDrags = shareDrags(store, sync.presence)

  const screen = { store, page, topbar: chrome.topbar }
  const status =
    serverSync && hosted
      ? showServer(serverSync, {
          ...screen,
          exportBoard: exportFile,
          checkSession: hosted.checkSession,
          onSignedOut: hosted.onSignedOut,
        })
      : showPeers(sync, screen)

  // ---------- startup ----------

  await sync.ready
  if (!readOnly) {
    store.migrate()
    store.registerUser(me.id, me.name)
  }
  if (initialData) {
    try {
      importBoard(store, initialData, { asNewBoard: true })
      store.clearHistory()
      toast('Board created from file. Share the link to work on it together.')
    } catch (err) {
      toast(errorMessage(err), { tone: 'danger' })
    }
  }
  syncTitle()
  renderPeople()
  board.fitAll()
  chrome.history.update()

  // A board that's still empty (just joined from a link) says where its content is until it
  // arrives, then fits the view to it; if you draw the first item yourself the view stays put.
  status.opened(!isNew && !initialData && store.items.size === 0)
  if (store.items.size === 0) {
    const once = (_event: unknown, transaction: Y.Transaction) => {
      if (store.items.size === 0) return
      store.items.unobserve(once)
      status.filled()
      if (!transaction.local) setTimeout(() => board.fitAll(), 50)
    }
    store.items.observe(once)
  }

  return {
    async close() {
      closePopover()
      unbindKeys()
      offHistory()
      offPeers()
      offMove()
      offDrags()
      status.destroy()
      chrome.history.destroy()
      clipboard.destroy()
      images.destroy()
      store.meta.unobserve(syncTitle)
      board.destroy()
      await sync.destroy()
      store.doc.destroy()
    },
  }
}

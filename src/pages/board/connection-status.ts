// What the board screen says about where the board is kept: the note on an empty board while its
// content is on the way, the warnings on a full one, and the badge while changes aren't saved.
import { button, h, openDialog, toast } from '../../ui/ds/index.ts'
import { createJoinNotice } from '../../ui/join-notice.ts'
import { SEARCH_MS, joinState } from '../../sync/status.ts'
import type { JoinFacts } from '../../sync/status.ts'
import type { Connection } from '../../sync/index.ts'
import type { ServerConnection, ServerStatus } from '../../sync/server.ts'
import type { RoomError } from '../../sync/room.ts'
import type { Store } from '../../core/store.ts'
import type { createTopbar } from '../../ui/topbar.ts'

interface Screen {
  store: Store
  page: HTMLElement
  topbar: Pick<ReturnType<typeof createTopbar>, 'setBadge'>
}

export interface ConnectionStatus {
  /** The board is open. `waiting`: it's still empty, and its content is with teammates. */
  opened: (waiting: boolean) => void
  /** Something was added to an empty board. */
  filled: () => void
  destroy: () => void
}

/** A peer-to-peer board: its content lives in the browsers of the people who have it. */
export function showPeers(sync: Connection, { store, page, topbar }: Screen): ConnectionStatus {
  const notice = createJoinNotice()
  page.append(notice.root)
  const facts: JoinFacts = { peers: 0, connectFailed: false, relaysFailed: false, waited: false }
  // until the local copy is loaded nothing is known; once a teammate connects or content shows up, the note is done
  let joining: 'loading' | 'open' | 'done' = 'loading'
  function update() {
    if (joining === 'loading') return
    const state = joinState({ ...facts, peers: sync.peerCount() })
    if (joining === 'open' && (state === 'connected' || store.items.size > 0)) joining = 'done'
    notice.set(joining === 'open' ? state : null)
  }
  const waitTimer = setTimeout(() => {
    facts.waited = true
    update()
  }, SEARCH_MS)
  const offPeers = sync.presence.onPeers(update)

  const warned = new Set<string>()
  function onError({ code }: RoomError) {
    if (code === 'relay-failed') facts.relaysFailed = true
    else if (code === 'peer-connect-failed') facts.connectFailed = true
    else return
    update()
    if (joining === 'open' || warned.has(code)) return
    warned.add(code)
    toast(
      code === 'relay-failed'
        ? "Can't reach the relays that introduce teammates. Check your connection."
        : "Couldn't connect to a teammate: your networks won't connect to each other. Mobile data and office networks often block direct connections.",
      { tone: 'danger', timeout: 10000 },
    )
  }
  const offError = sync.onError(onError)

  sync.onStorageFail(() => {
    topbar.setBadge('Not saved', "This browser can't save the board: it's gone from here when you close this tab")
    toast("This browser can't save the board. Export it before you close this tab.", { tone: 'danger', timeout: 10000 })
  })

  return {
    opened(waiting) {
      joining = waiting ? 'open' : 'done'
      update()
    },
    filled: update,
    destroy() {
      clearTimeout(waitTimer)
      offPeers()
      offError()
    },
  }
}

export interface ServerScreen extends Screen {
  exportBoard: () => void
  /** asks the server whether the session is still valid */
  checkSession?: () => Promise<boolean>
  onSignedOut?: () => void
}

/** A self-hosted board: its content comes from the server, which also decides who may open it. */
export function showServer(
  sync: ServerConnection,
  { store, page, topbar, exportBoard, checkSession, onSignedOut }: ServerScreen,
): ConnectionStatus {
  const notice = createJoinNotice()
  page.append(notice.root)
  let wasOffline = false
  let sessionTimer: ReturnType<typeof setTimeout> | undefined

  function show(status: ServerStatus) {
    if (status === 'connected' || status === 'too-large') {
      clearTimeout(sessionTimer)
      if (status === 'connected' && wasOffline) toast('Back online. Your changes are synced.')
      wasOffline = false
      if (notice.root.dataset.state !== 'forbidden') notice.set(null)
      if (status === 'too-large') showTooLarge()
      return
    }
    if (status === 'offline' && !wasOffline) {
      wasOffline = true
      // a refused connection may mean the session ended: ask once it has failed for a while
      clearTimeout(sessionTimer)
      sessionTimer = setTimeout(async () => {
        if (sync.status() === 'connected' || !checkSession) return
        if (!(await checkSession())) onSignedOut?.()
        else if (store.items.size) toast("You're offline. Changes are kept here and sent when you're back.")
      }, 3000)
    }
    if (!store.items.size) notice.set(status === 'offline' ? 'server-offline' : 'server-connecting')
  }

  /** The server has no room for my changes: they stay in this browser until there is. */
  function showTooLarge() {
    topbar.setBadge('Not saved', 'Too large for the server: your latest changes are only in this browser')
    openDialog({
      title: 'Your changes are too large',
      className: 'ds-dialog--small',
      content: h(
        'div',
        { class: 'ds-stack' },
        h('p', {
          class: 'ds-body',
          text: 'The server has no room for your latest changes, so they are only in this browser. Export the board and import the file as a new one: it keeps everything on the board and leaves out its history. Or delete what you no longer need and reload the page.',
        }),
        h(
          'div',
          { class: 'ds-dialog__actions' },
          button({ label: 'Export the board', icon: 'download', variant: 'primary', onClick: exportBoard }),
        ),
      ),
    })
  }

  const offStatus = sync.onStatus(show)
  show(sync.status())
  // the server refused this board: access was removed, or it went to the trash
  const offError = sync.onError(() => notice.set('forbidden'))
  sync.onStorageFail(() =>
    toast("This browser can't keep a copy of the board: your changes are only saved while you're online.", {
      tone: 'danger',
      timeout: 10000,
    }),
  )

  return {
    opened() {},
    filled() {},
    destroy() {
      clearTimeout(sessionTimer)
      offStatus()
      offError()
    },
  }
}

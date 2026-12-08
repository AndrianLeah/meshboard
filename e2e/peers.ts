// Several people on one board in real browsers, still off the network: a Nostr relay inside the
// test introduces them, WebRTC connects them over this machine's own addresses, and chosen pairs
// can be blocked from connecting directly, as strict networks do.
import type { Browser, BrowserContext, Page } from '@playwright/test'

type Json = unknown
interface Subscription {
  topics: Set<string>
  seen: Set<string>
}
interface NostrEvent {
  id: string
  tags: string[][]
}

/** Chromium flags: real local addresses instead of mDNS names, and loopback allowed. */
export const PEER_LAUNCH_ARGS = ['--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection']

/**
 * One relay for every Nostr address the app tries: it keeps subscriptions by topic (the `#x`
 * filter Trystero uses) and hands each event once to every subscription that wants it.
 */
export function createNostrRelay() {
  const sockets = new Set<{ send: (msg: string) => void; subs: Map<string, Subscription> }>()

  const deliver = (event: NostrEvent) => {
    const topics = event.tags.filter((t) => t[0] === 'x').map((t) => t[1])
    for (const socket of sockets)
      for (const [subId, sub] of socket.subs)
        if (!sub.seen.has(event.id) && topics.some((t) => sub.topics.has(t))) {
          sub.seen.add(event.id)
          socket.send(JSON.stringify(['EVENT', subId, event]))
        }
  }

  return {
    async attach(context: BrowserContext) {
      await context.routeWebSocket(/^wss?:/, (ws) => {
        const socket = { send: (msg: string) => ws.send(msg), subs: new Map<string, Subscription>() }
        sockets.add(socket)
        ws.onClose(() => sockets.delete(socket))
        ws.onMessage((raw) => {
          let msg: Json
          try {
            msg = JSON.parse(String(raw))
          } catch {
            return
          }
          if (!Array.isArray(msg)) return
          const [type, ...rest] = msg as [string, ...Json[]]
          if (type === 'REQ') {
            const [subId, ...filters] = rest as [string, ...Record<string, Json>[]]
            const topics = new Set(filters.flatMap((f) => (Array.isArray(f['#x']) ? (f['#x'] as string[]) : [])))
            socket.subs.set(subId, { topics, seen: new Set() })
            ws.send(JSON.stringify(['EOSE', subId]))
          } else if (type === 'CLOSE') {
            socket.subs.delete(rest[0] as string)
          } else if (type === 'EVENT') {
            const event = rest[0] as NostrEvent
            ws.send(JSON.stringify(['OK', event.id, true, '']))
            deliver(event)
          }
        })
      })
    },
  }
}

/**
 * Makes the listed pairs of people unable to connect directly: each side drops the other's
 * network addresses, so their connection attempt times out as it would behind a strict NAT.
 * ICE servers are dropped too, so no STUN request leaves the machine.
 */
export function createNetwork(blocked: [string, string][]) {
  const owners = new Map<string, string>() // ICE username fragment → person
  const isBlocked = (a: string, b: string) => blocked.some(([x, y]) => (x === a && y === b) || (x === b && y === a))

  return {
    async attach(context: BrowserContext, person: string) {
      await context.exposeBinding('__meshboardNet', (_source, op: string, ufrag: string) => {
        if (op === 'own') owners.set(ufrag, person)
        else if (op === 'blocked') return isBlocked(person, owners.get(ufrag) ?? '')
        return false
      })
      await context.addInitScript(() => {
        const net = (window as unknown as { __meshboardNet: (op: string, ufrag: string) => Promise<boolean> })
          .__meshboardNet
        const ufragOf = (sdp: string | undefined) => /a=ice-ufrag:(\S+)/.exec(sdp ?? '')?.[1] ?? ''
        const Native = window.RTCPeerConnection
        class Filtered extends Native {
          private cut = false
          constructor(config?: RTCConfiguration) {
            super({ ...config, iceServers: [] })
          }
          override async setLocalDescription(desc?: RTCLocalSessionDescriptionInit): Promise<void> {
            await super.setLocalDescription(desc)
            await net('own', ufragOf(this.localDescription?.sdp))
          }
          override async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
            this.cut = await net('blocked', ufragOf(desc.sdp))
            const sdp = this.cut ? desc.sdp?.replace(/^a=candidate:.*\r?\n/gm, '') : desc.sdp
            return super.setRemoteDescription({ type: desc.type, sdp })
          }
          override async addIceCandidate(candidate?: RTCIceCandidateInit | null): Promise<void> {
            if (!this.cut) return super.addIceCandidate(candidate ?? undefined)
          }
        }
        window.RTCPeerConnection = Filtered
      })
    },
  }
}

/** A person in their own browser profile (their own name and storage). */
export async function openPerson(
  browser: Browser,
  {
    baseURL,
    person,
    relay,
    network,
  }: {
    baseURL: string | undefined
    person: string
    relay: ReturnType<typeof createNostrRelay>
    network: ReturnType<typeof createNetwork>
  },
): Promise<Page> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } })
  await relay.attach(context)
  await network.attach(context, person)
  return context.newPage()
}

/** Opens an invite link as someone new and joins with their name. */
export async function joinBoard(page: Page, url: string, name: string): Promise<void> {
  await page.goto(url)
  await page.getByPlaceholder('How others will see you').fill(name)
  await page.getByRole('button', { name: 'Join the board' }).click()
  await page.locator('.board').waitFor()
}

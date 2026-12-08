// Teammates relay for each other: when two of them can't connect directly, the board still syncs
// through a third who reaches both. Real WebRTC between three browser profiles, off the network.
import { test, expect } from '@playwright/test'
import { addNote, createBoard } from './fixtures.ts'
import { PEER_LAUNCH_ARGS, createNetwork, createNostrRelay, joinBoard, openPerson } from './peers.ts'

test.use({ launchOptions: { args: PEER_LAUNCH_ARGS } })

test('two teammates who cannot connect directly still sync through a third', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const relay = createNostrRelay()
  const network = createNetwork([['anna', 'giulia']])
  const open = (person: string) => openPerson(browser, { baseURL, person, relay, network })
  const [anna, marco, giulia] = await Promise.all([open('anna'), open('marco'), open('giulia')])
  let annaFailed = 0
  anna.on('console', (msg) => void (msg.text().includes('peer-connect-failed') && annaFailed++))

  await createBoard(anna, 'Anna')
  await joinBoard(marco, anna.url(), 'Marco')
  await joinBoard(giulia, anna.url(), 'Giulia')

  // Marco reaches both; Anna and Giulia only reach each other through him
  await expect(marco.locator('.topbar__share')).toContainText('3 online', { timeout: 30_000 })

  await addNote(anna, 500, 400, 'From Anna')
  await expect(marco.locator('.item--note', { hasText: 'From Anna' })).toHaveCount(1)
  await expect(giulia.locator('.item--note', { hasText: 'From Anna' })).toHaveCount(1, { timeout: 45_000 })
  await addNote(giulia, 500, 600, 'From Giulia')
  await expect(anna.locator('.item--note', { hasText: 'From Giulia' })).toHaveCount(1, { timeout: 45_000 })

  // presence goes the same way: each sees the other online
  await expect(anna.locator('.topbar__share')).toContainText('3 online')
  await expect(giulia.locator('.topbar__share')).toContainText('3 online')

  // Anna's direct connection to Giulia does fail, but she isn't warned: Giulia is reached anyway
  await expect.poll(() => annaFailed, { timeout: 45_000 }).toBeGreaterThan(0)
  await anna.waitForTimeout(6_000) // past the grace period in src/sync/p2p.ts
  await expect(anna.getByText("Couldn't connect to a teammate")).toHaveCount(0)
})

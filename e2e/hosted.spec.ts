// Self-hosted Meshboard in a real browser, against the real server: signing in, the dashboard,
// a board that's there for whoever opens it later, and sharing with viewers or nobody.
import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'

/** A new person: a fresh browser context, signed in with `name` on `path`. */
async function person(browser: Browser, name: string, path = '/'): Promise<Page> {
  // no service worker: Playwright can't stand in for addresses (page.route) behind one
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
  // the app's own Content-Security-Policy must never get in its way
  page.on('console', (m) => {
    if (/Content.Security.Policy/i.test(m.text())) throw new Error(`CSP violation: ${m.text()}`)
  })
  await page.goto(path)
  await page.getByPlaceholder('How others will see you').fill(name)
  await page.getByRole('button', { name: 'Continue' }).click()
  return page
}

async function newBoard(page: Page, title: string): Promise<string> {
  await page.getByRole('button', { name: 'New board' }).click()
  await expect(page).toHaveURL(/\/b\/[\w-]{16,}$/)
  await expect(page.locator('.board')).toBeVisible()
  await page.getByLabel('Board title').fill(title)
  await page.getByLabel('Board title').press('Enter')
  return new URL(page.url()).pathname
}

async function addNote(page: Page, x: number, y: number, text: string) {
  await page.mouse.dblclick(x, y)
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
  await expect(page.locator('.item--note', { hasText: text })).toHaveCount(1)
}

/** Sets the board's general access from the share dialog. */
async function share(page: Page, who: string, level?: 'can view' | 'can edit') {
  await page.getByRole('button', { name: 'Share' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Who can open it').selectOption({ label: who })
  if (level) await dialog.getByLabel('What they can do').selectOption({ label: level })
  await expect(dialog.getByLabel('Who can open it')).toHaveValue(who === 'Only people added' ? 'none' : 'org')
  await page.keyboard.press('Escape')
}

test('a board is kept on the server: a teammate opens it later and finds the content', async ({ browser }) => {
  const anna = await person(browser, 'Anna')
  await expect(anna.getByRole('heading', { name: 'All boards' })).toBeVisible()
  const path = await newBoard(anna, 'Kept on the server')
  await addNote(anna, 500, 400, 'Still here tomorrow')
  // give the server its couple of seconds to save, then Anna leaves
  await anna.waitForTimeout(2500)
  await anna.context().close()

  const marco = await person(browser, 'Marco', path)
  await expect(marco.locator('.item--note', { hasText: 'Still here tomorrow' })).toHaveCount(1)
  await expect(marco).toHaveTitle('Kept on the server · Meshboard')
  await marco.context().close()
})

test('the dashboard: cards with a preview, search, stars and the trash', async ({ browser }) => {
  const anna = await person(browser, 'Anna Dash')
  await newBoard(anna, 'Quarterly planning')
  await addNote(anna, 400, 300, 'Hire two people')
  await anna.waitForTimeout(2500)
  await anna.getByRole('button', { name: 'All boards' }).click()

  const card = anna.locator('.dash__card', { hasText: 'Quarterly planning' })
  await expect(card).toBeVisible()
  await expect(card.locator('.dash__thumb img')).toBeVisible()
  await expect(card).toContainText('Edited')

  await anna.getByRole('searchbox', { name: 'Search boards' }).fill('quarterly')
  await expect(anna.locator('.dash__card')).toHaveCount(1)
  await anna.getByRole('searchbox', { name: 'Search boards' }).fill('nothing like this')
  await expect(anna.getByText('No boards match these filters.')).toBeVisible()
  await anna.getByRole('button', { name: 'Clear filters' }).click()

  await card.hover()
  await card.getByRole('button', { name: 'Quarterly planning: more' }).click()
  await anna.getByRole('menuitem', { name: 'Star' }).click()
  await anna.getByRole('button', { name: /^Starred/ }).click()
  await expect(anna.locator('.dash__card', { hasText: 'Quarterly planning' })).toBeVisible()

  await anna.getByRole('button', { name: /^All boards/ }).click()
  await card.hover()
  await card.getByRole('button', { name: 'Quarterly planning: more' }).click()
  await anna.getByRole('menuitem', { name: 'Move to trash' }).click()
  await expect(anna.locator('.dash__card', { hasText: 'Quarterly planning' })).toHaveCount(0)
  await anna.getByRole('button', { name: /^Trash/ }).click()
  await expect(anna.locator('.dash__card', { hasText: 'Quarterly planning' })).toBeVisible()
  await anna.context().close()
})

test('a viewer can look but not change the board', async ({ browser }) => {
  const anna = await person(browser, 'Anna Owner')
  const path = await newBoard(anna, 'Read me')
  await addNote(anna, 500, 400, 'Look, do not touch')
  await share(anna, 'Everyone at Acme', 'can view')

  const giulia = await person(browser, 'Giulia', path)
  await expect(giulia.locator('.item--note', { hasText: 'Look, do not touch' })).toHaveCount(1)
  await expect(giulia.getByText('View only')).toBeVisible()
  await expect(giulia.getByLabel('Board title')).toBeDisabled()
  await expect(giulia.getByRole('navigation', { name: 'Tools' })).toHaveCount(0)
  await expect(anna.getByRole('navigation', { name: 'Tools' })).toBeVisible()
  await giulia.mouse.dblclick(300, 300)
  await giulia.keyboard.type('sneaky')
  await expect(giulia.locator('.item--note')).toHaveCount(1)
  await anna.context().close()
  await giulia.context().close()
})

test('a teammate sees a note move while it is being dragged', async ({ browser }) => {
  const anna = await person(browser, 'Anna Drags')
  const path = await newBoard(anna, 'Live drag')
  await addNote(anna, 500, 400, 'Follow me')
  await share(anna, 'Everyone at Acme', 'can view')
  const marco = await person(browser, 'Marco Watches', path)
  const seen = marco.locator('.item--note', { hasText: 'Follow me' })
  await expect(seen).toHaveCount(1)
  const place = (page: Page) => page.locator('.item--note').evaluate((el) => (el as HTMLElement).style.transform)
  const start = await place(anna)

  await anna.mouse.move(500, 400)
  await anna.mouse.down()
  await anna.mouse.move(700, 450, { steps: 10 })
  const held = await place(anna)
  expect(held).not.toBe(start)
  await expect.poll(() => place(marco)).toBe(held)
  await anna.mouse.up()
  await marco.waitForTimeout(600)
  expect(await place(marco)).toBe(held)
  await anna.context().close()
  await marco.context().close()
})

test('two people type in the same note at once: both keep their words, and their caret', async ({ browser }) => {
  const anna = await person(browser, 'Anna Types')
  const path = await newBoard(anna, 'Same note')
  await addNote(anna, 500, 400, 'Launch')
  await share(anna, 'Everyone at Acme', 'can edit')
  const marco = await person(browser, 'Marco Types', path)
  const note = (page: Page) => page.locator('.item--note')
  await expect(note(marco)).toContainText('Launch')

  await note(anna).dblclick()
  await note(marco).dblclick()
  await marco.keyboard.press('Control+Home')
  // letter by letter, both at the same time: Anna at the end, Marco at the start
  await Promise.all([anna.keyboard.type(' on Friday', { delay: 40 }), marco.keyboard.type('Big ', { delay: 90 })])
  for (const page of [anna, marco]) await expect(note(page).locator('.note__text')).toHaveText('Big Launch on Friday')
  // a new last line, then more: the caret is still where each of them left it
  await anna.keyboard.press('Enter')
  await marco.keyboard.type('red ')
  await expect(note(anna)).toContainText('Big red Launch')
  await anna.keyboard.type('or Monday')
  // Marco composes a word, as with a Japanese keyboard, while Anna types: neither breaks the other's
  const ime = await marco.context().newCDPSession(marco)
  await ime.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 })
  await anna.keyboard.type('!')
  await expect(note(anna)).toContainText('Big red にLaunch on Friday')
  await ime.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 })
  await ime.send('Input.insertText', { text: '日本 ' })
  await marco.keyboard.type('go ')
  for (const page of [anna, marco]) {
    await page.keyboard.press('Escape')
    await expect
      .poll(() =>
        note(page)
          .locator('.note__text')
          .evaluate((el) => el.textContent),
      )
      .toBe('Big red 日本 go Launch on Friday\nor Monday!')
  }
  await anna.context().close()
  await marco.context().close()
})

test('a board shared with nobody else says so to others', async ({ browser }) => {
  const anna = await person(browser, 'Anna Private')
  const path = await newBoard(anna, 'Just mine')
  await share(anna, 'Only people added')
  const luca = await person(browser, 'Luca', path)
  await expect(luca.getByRole('heading', { name: "This board can't be opened" })).toBeVisible()
  await luca.getByRole('button', { name: 'Go to your boards' }).click()
  await expect(luca.getByRole('heading', { name: 'All boards' })).toBeVisible()
  await expect(luca.locator('.dash__card', { hasText: 'Just mine' })).toHaveCount(0)
  await anna.context().close()
  await luca.context().close()
})

// a 1×1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

test('images: uploaded through the endpoint, pasted by address, refused from other sites', async ({ browser }) => {
  const anna = await person(browser, 'Anna Images')
  const uploads: string[] = []
  await anna.route('https://uploads.example/files', async (route) => {
    uploads.push(route.request().method())
    await route.fulfill({
      json: { data: { url: 'https://images.example/cat.png', width: 64, height: 48 } },
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await anna.route('https://images.example/**', (route) => route.fulfill({ body: PNG, contentType: 'image/png' }))
  await newBoard(anna, 'Pictures')

  // the image button sends the file to the endpoint; the board gets the address it answers
  const chooser = anna.waitForEvent('filechooser')
  await anna.getByRole('button', { name: 'Image' }).click()
  await (await chooser).setFiles({ name: 'cat.png', mimeType: 'image/png', buffer: PNG })
  const cat = anna.locator('.item--image img[src="https://images.example/cat.png"]')
  await expect(cat).toBeVisible()
  expect(uploads).toEqual(['POST'])
  await expect.poll(() => cat.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1)
  const box = await anna.locator('.item--image').first().boundingBox()
  expect(Math.round(box!.width / box!.height)).toBe(Math.round(64 / 48))

  const paste = (text: string) =>
    anna.evaluate((t) => {
      const data = new DataTransfer()
      data.setData('text/plain', t)
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }))
    }, text)
  await paste('https://images.example/dog.png')
  await expect(anna.locator('.item--image')).toHaveCount(2)
  await paste('https://elsewhere.example/tracker.png')
  await expect(anna.getByText('Images can only come from images.example.')).toBeVisible()
  await expect(anna.locator('.item--image')).toHaveCount(2)
  await anna.context().close()
})

// 4413: past MAX_BOARD_BYTES; 1009: one change past MAX_MESSAGE_BYTES
for (const code of [4413, 1009])
  test(`changes the server has no room for (${code}) are reported once, not sent forever`, async ({ browser }) => {
    const anna = await person(browser, 'Anna Full')
    await newBoard(anna, 'Too much')
    // a server that takes nothing in, and then refuses
    let connections = 0
    let full = false
    await anna.routeWebSocket(/\/sync\?/, (ws) => {
      connections++
      ws.onMessage(() => void (full && ws.close({ code })))
    })
    await anna.reload()
    await expect(anna.locator('.board')).toBeVisible()
    await addNote(anna, 500, 400, 'One note too many')
    full = true
    await anna.mouse.move(600, 500)
    const dialog = anna.getByRole('dialog', { name: 'Your changes are too large' })
    await expect(dialog).toBeVisible()
    await anna.waitForTimeout(3000)
    expect(connections).toBe(1)
    const download = anna.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Export the board' }).click()
    const file = await download
    // what the server never got is in the file
    expect(await readFile(await file.path(), 'utf8')).toContain('One note too many')
    await anna.context().close()
  })

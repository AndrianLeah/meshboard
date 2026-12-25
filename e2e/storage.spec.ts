// A peer-to-peer board lives in this browser: when the browser can't keep it, the board says so.
import { test, expect, createBoard, addNote } from './fixtures.ts'

test('a browser that cannot open its storage: the board works, and says it is not saved', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException('Internal error opening backing store', 'UnknownError')
    }
  })
  await createBoard(page)
  await expect(page).toHaveTitle('Untitled board · Meshboard')
  await expect(page.getByText("This browser can't save the board")).toBeVisible()
  await expect(page.locator('.topbar__badge')).toHaveText('Not saved')
  await addNote(page, 500, 400, 'Still works')
  await expect(page.locator('.item--note')).toHaveCount(1)
  await page.getByRole('button', { name: 'All boards' }).click()
  await expect(page.getByRole('button', { name: 'Create a new board' })).toBeVisible()
})

test('a full disk while working is reported once', async ({ page }) => {
  await createBoard(page)
  await addNote(page, 500, 400, 'Saved')
  await expect(page.locator('.topbar__badge')).toBeHidden()
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args)
      this.transaction.abort() // what the browser does past its quota
      return request
    }
  })
  await addNote(page, 800, 400, 'Not saved')
  await expect(page.locator('.topbar__badge')).toHaveText('Not saved')
  await addNote(page, 800, 600, 'Nor this')
  await expect(page.getByText("This browser can't save the board")).toHaveCount(1)
})

test('the browser is asked to keep the boards once there is something to keep', async ({ page }) => {
  await page.addInitScript(() => {
    const asked = { times: 0 }
    Object.assign(window, { asked })
    navigator.storage.persist = async () => {
      asked.times++
      return true
    }
  })
  const times = () => page.evaluate(() => (window as unknown as { asked: { times: number } }).asked.times)
  await createBoard(page)
  await page.waitForTimeout(300)
  expect(await times()).toBe(0)
  await addNote(page, 500, 400, 'One')
  await addNote(page, 800, 400, 'Two')
  expect(await times()).toBe(1)
})

import { expect, test } from '@playwright/test'

// The shader that hides the part a wheel-arch cut removes, on the editor's
// materials and on the drawings' lines (`tests/browser/cut.ts`).
test('a cut discards what lies under its profile', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto('/tests/browser/cut.html')
  await expect(page.locator('#result')).toHaveText(/^PASS/, { timeout: 30_000 })
  expect(errors).toEqual([])
})

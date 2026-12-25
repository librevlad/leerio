import { test as base, expect } from '@playwright/test'
import path from 'path'

type Fixtures = {
  takeScreenshot: (name: string) => Promise<void>
}

export const test = base.extend<Fixtures>({
  takeScreenshot: async ({ page }, use, testInfo) => {
    const fn = async (name: string) => {
      const project = testInfo.project.name
      const filePath = path.join('e2e', 'screenshots', `${project}--${name}.png`)
      // Not in the middle of a transition. The progress bar starts a new one all the time, so no longer than that
      await page.evaluate(() => {
        const ending = document
          .getAnimations()
          .filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
        return Promise.race([
          Promise.allSettled(ending.map((a) => a.finished)).then(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ])
      })
      await page.screenshot({ path: filePath, fullPage: false })
    }
    await use(fn)
  },
})

export { expect }

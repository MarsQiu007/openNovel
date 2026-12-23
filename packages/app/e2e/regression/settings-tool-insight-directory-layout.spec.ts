import { expect, test } from "@playwright/test"
import { mockOpenNovelServer } from "../utils/mock-server"

// V2 设置页的日志目录行曾用经典 TextField 搭配 V2 按钮：输入框按 100% 撑开，
// 把“选择…”挤成两行。这里断言切换后的输入框与按钮同高，且按钮文字不换行。
test("tool insight directory row keeps the V2 field and pick button aligned", async ({ page }) => {
  const directory = "C:/Users/test/NovelProject"

  await page.addInitScript(() => {
    localStorage.setItem("opennovel-color-scheme", "dark")
    localStorage.setItem("settings.v3", JSON.stringify({ general: { newLayoutDesigns: true } }))
  })
  await mockOpenNovelServer(page, {
    sessions: [],
    provider: { id: "opennovel", model: "gpt-4", provider: "opennovel" },
    directory,
    project: { id: "proj-tool-insight-e2e", directory },
  })

  await page.goto("/", { waitUntil: "load" })
  await page.keyboard.press(process.platform === "darwin" ? "Meta+," : "Control+,")

  const dialog = page.locator(".settings-v2-dialog")
  await expect(dialog).toBeVisible()
  const row = dialog.locator('[data-action="settings-tool-insight-directory"]')
  await row.scrollIntoViewIfNeeded()
  const field = row.locator('[data-component="text-input-v2"]')
  const pickButton = row.getByRole("button", { name: "选择…" })

  await expect(field).toBeVisible()
  await expect(pickButton).toBeVisible()

  const fieldBox = await field.boundingBox()
  const buttonBox = await pickButton.boundingBox()
  expect(fieldBox).not.toBeNull()
  expect(buttonBox).not.toBeNull()
  expect(buttonBox!.height).toBe(fieldBox!.height)
  expect(buttonBox!.y).toBe(fieldBox!.y)

  const buttonMetrics = await pickButton.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    whiteSpace: getComputedStyle(el).whiteSpace,
  }))
  expect(buttonMetrics.whiteSpace).toBe("nowrap")
  expect(buttonMetrics.scrollHeight).toBeLessThanOrEqual(buttonMetrics.clientHeight)
})

import { app, Menu, nativeImage, Tray } from "electron"
import type { NativeImage } from "electron"
import { join } from "node:path"

import { write as writeLog } from "./logging"
import { sendMenuCommand } from "./ipc"
import { getStore } from "./store"
import { trayController, getLastFocusedWindow, iconsDir, restoreHiddenWindows, setAppQuitting, trayMenuItems } from "./windows"

let tray: Tray | undefined

const trayRegisterRetryDelays = [2000, 5000]

export function createTray() {
  if (process.platform === "darwin") return
  const icon = process.platform === "win32" ? "icon.ico" : "32x32.png"
  const path = join(iconsDir(), icon)
  const image = nativeImage.createFromPath(path)
  if (image.isEmpty()) {
    writeLog("tray", "tray icon image is empty", { path }, "warn")
    return
  }
  mountTray(image, 0)
}

function mountTray(image: NativeImage, retryIndex: number) {
  const candidate = new Tray(image)
  // Windows 下 Shell_NotifyIcon 失败时 new Tray 不抛异常，但 getBounds 返回全 0；
  // 未注册成功不能标记托盘可用，否则关闭挂起会把窗口藏成无托盘入口的后台窗口。
  if (process.platform === "win32" && candidate.getBounds().width === 0) {
    candidate.destroy()
    writeLog("tray", "tray registration failed", { attempt: retryIndex + 1 }, "warn")
    if (retryIndex < trayRegisterRetryDelays.length) {
      setTimeout(() => {
        if (!tray) mountTray(image, retryIndex + 1)
      }, trayRegisterRetryDelays[retryIndex])
    }
    return
  }
  tray = candidate
  trayController.markTrayCreated()
  tray.setToolTip("OpenNovel")
  rebuildMenu()
  tray.on("click", () => restoreHiddenWindows())
  // renderer 语言切换经 main IPC 写入同一缓存实例，重建后下一次弹出的菜单即为新语言。
  getStore("opennovel.global.dat").onDidChange("language", () => rebuildMenu())
}

function rebuildMenu() {
  if (!tray) return
  const menu = Menu.buildFromTemplate(
    trayMenuItems().map((item) => ({
      label: item.label,
      click: () => {
        if (item.id === "quit") return quitFromTray()
        if (item.id === "settings") return openSettingsFromTray()
        restoreHiddenWindows()
      },
    })),
  )
  tray.setContextMenu(menu)
}

function openSettingsFromTray() {
  restoreHiddenWindows()
  // 与 macOS 菜单 Cmd+, 同一命令通道，导航动作由 renderer 注册。
  const win = getLastFocusedWindow()
  if (win) sendMenuCommand(win, "settings.open")
}

function quitFromTray() {
  setAppQuitting()
  app.quit()
}

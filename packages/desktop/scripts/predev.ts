import { $ } from "bun"
import { existsSync } from "node:fs"
import { resolve } from "node:path"

await $`bun ./scripts/copy-icons.ts ${process.env.OPENNOVEL_CHANNEL ?? "dev"}`

if (process.platform === "win32") {
  // bun 在 Windows 给部分缓存/垫片 exe 写入 Medium 文件完整性标签，会把进程 IL 封顶为 Medium；
  // 当桌面 Shell 运行在 High IL 时 Shell_NotifyIcon 会被 UIPI 拒绝。High 标签只解除封顶、不提升权限。
  ;[
    "../node_modules/electron/dist/electron.exe",
    "../../../node_modules/electron/dist/electron.exe",
    "../node_modules/.bin/electron-vite.exe",
    "../../../node_modules/.bin/electron-vite.exe",
  ]
    .map((rel) => resolve(import.meta.dir, rel))
    .filter((file) => existsSync(file))
    .filter((file) => Bun.spawnSync(["icacls.exe", file]).stdout.toString().includes("Medium Mandatory Level"))
    .forEach((file) => {
      Bun.spawnSync(["icacls.exe", file, "/setintegritylevel", "High"])
    })
}

await $`cd ../opennovel && bun script/build-node.ts`

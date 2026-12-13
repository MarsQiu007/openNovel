# Proposal

## Why

本机 Windows 环境运行 HttpApi 练习器全量（或 `--start-at v2.pty.list --stop-at v2.session.permission.create`）时，`v2.session.permission.create` 稳定失败：期望 `effect === "ask"`，实际返回 `effect === "allow"`（issue #35 的第二根因，与引导批竞态相互独立）。

根因是 Windows 正/反斜杠路径混用导致向上查找越过项目根边界：

1. `SessionTable.directory` 经 `DatabasePath.directoryColumn()` 在 Windows 落库/读出时统一为**正斜杠**（`C:/...`）；而 `Project.resolve()` → `Git.repo.discover()` → `resolvePath()` 经 `path.normalize/resolve` 产出**反斜杠**（`C:\...`）作为 `project.directory`。
2. 会话级请求经 `SessionLocationMiddleware` 用 DB 中的正斜杠目录构建 `location.directory`，与反斜杠的 `location.project.directory` 分隔符不一致。`Config` 直接将二者作为 `start` 与 `stop` 传给 `FSUtil.up`。
3. `FSUtil.up` / `globUp` / `findUp` 用原始字符串 `stop === current` 判断终止边界。`start` 为正斜杠时，首轮 `dirname` 后 `current` 变为反斜杠，走到项目根时与正斜杠的 `stop` 永不相等，边界失效并一路逃逸到上级目录（如用户主目录）。
4. 一旦上级目录存在 `.novel` 标记，`Config` 的自动装配（autoWire）会把普通项目误判为 novel 项目，装载 `novel-writer-v2`、移除 `build` 并将默认 agent 切为 `director`（权限 `read: allow` / `*: allow`），使读取 `.env` 返回 `allow` 而非 `ask`。定向单跑 permission 场景时动态 `import("@opennovel-ai/plugin/novel-writer-v2")` 尚未完成，请求偶然读到 `build`；多场景运行时模块已缓存，`novel-writer` 同步完成注册，问题必现。

## What Changes

- **统一向上遍历边界**：`FSUtil.findUp` / `up` / `globUp` 在入口将 `start` 与 `stop`（若提供）按当前平台规范路径解析，保证边界比较基于同平台规范路径，不因正/反斜杠或路径表示差异越过 `stop`。
- **练习器断言可观测性**：`httpapi-exercise` 的 `v2.session.permission.create` 断言失败时输出实际 `effect` 值，避免仅靠布尔断言猜测返回值。
- **规格补全**：在 `novel-writer-wiring` 中新增自动装配向上发现不得越过项目根边界的可验证需求。
- **回归测试**：`filesystem.test.ts` 覆盖混用分隔符下 `findUp` / `up` / `globUp` 不越过 `stop`；`config.test.ts` 覆盖会话目录与项目根分隔符不一致且项目内无 `.novel` 时，不因上级目录存在 `.novel` 而触发自动装配。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `novel-writer-wiring`：明确自动装配的向上发现严格终止于项目根边界，路径分隔符差异不得导致越界读取上级目录 `.novel`。

## 非目标

- 不修改 `DatabasePath.directoryColumn()` 的正斜杠落库格式（跨平台兼容的既有存储契约）。
- 不修改 `Project.resolve` / `Git.repo.discover` 的路径产出风格，也不把所有调用方改为异步 `fs.realPath`。
- 不改动自动装配的配置优先级、显式 `plugins` 退出通道或全局配置目录语义。
- 不读取、修改或删除用户主目录下既有的 `.novel` 数据。
- 不改公开 Protocol / Server HttpApi → 无需重新生成 SDK；无 locale 文案变更。

## Impact

- **packages/core**：`src/fs-util.ts`（规范化 `findUp` / `up` / `globUp` 的 `start` 与 `stop`）、`test/filesystem/filesystem.test.ts` 与 `test/config/config.test.ts` 补充边界回归用例。
- **packages/opennovel**：`test/server/httpapi-exercise/index.ts` 增强 `v2.session.permission.create` 断言失败信息；修复后本机 Windows 全量练习器不再因越界自动装配误红。
- 兼容性：非 Windows 平台 `windowsPath` 原样透传，仅增加规范绝对路径解析；合法项目内的向上查找结果与顺序保持不变。

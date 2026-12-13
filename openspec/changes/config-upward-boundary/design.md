# Design

## 1. 根因链复核

- **路径表示分裂**：`DatabasePath.directoryColumn()` 在 Windows 将落库与读出的目录统一为正斜杠；而 `Project.resolve()` 经 Git 仓库发现与 `path.resolve` 产出反斜杠项目根。`InstructionContext.observe`（`instruction-context.ts:43-44`）在调用 `fs.up` 前先对 `start` 与 `stop` 做了 `fs.resolve` 归一化，因此未受影响；`Config` 层构建期直接透传 `location.directory` 与 `location.project.directory`，暴露了原始字符串比较的缺陷。
- **边界失效机理**：Windows 下 `path.dirname("C:/a/b")` 返回 `"C:\\a"`。当 `start` 为 `"C:/a/b"`、`stop` 为 `"C:\\a"` 时，第一轮循环后 `current` 即变为反斜杠，抵达 `"C:\\a"` 时与正斜杠 `stop` 比较为 `false`，继续向 `"C:\\"` 逃逸。
- **同类面排查**：`fs-util.ts` 中 `findUp`、`up`、`globUp` 三个向上遍历函数均使用 `stop === current` 原始比较，属于同一缺陷模式，必须一并修复，不能只补 `up` 留下同类隐患。
- **为何表现为权限 `allow`**：越界发现上级 `.novel` 后，`Config` 合成自动装配文档 → `ConfigExternalPlugin` 动态加载 `novel-writer-v2` → `registerWritingAgents` 移除 `build`、注册 `director`（`read: allow`、`*: allow`）并设为默认 agent → `read .env` 命中 `allow`。单跑 permission 场景时动态 import 未完成，请求先读到 `build`；全量运行时模块缓存已热，注册同步完成，问题必现。

## 2. 修复方案

在 `packages/core/src/fs-util.ts`：

1. 复用文件内既有的 `pathResolve` 与 `windowsPath`，在 `findUp`、`up`、`globUp` 入口统一计算规范化起点与终点：
   - `start` → `pathResolve(windowsPath(start))`
   - `stop` → `stop === undefined ? undefined : pathResolve(windowsPath(stop))`
2. 后续 `while` 循环从规范化后的 `start` 出发，逐级 `dirname` 向上，与规范化后的 `stop` 做字符串相等比较，到达项目根即停止。
3. 保持既有返回结构与查找顺序不变：命中当前层 → 判断是否到达 `stop` → 到达文件系统根则停止 → 否则进入父目录。

## 3. 关键权衡与安全性

- **为什么在 `FSUtil` 底座修而不是只改 `Config`**：`findUp` / `up` / `globUp` 是全部向上发现的公共出口。在底座统一规范化可一次性覆盖 `Config` 及所有现有/未来调用方，避免各调用点重复打补丁或再次漏接。
- **为什么用 `pathResolve(windowsPath(...))` 而非 `fs.realPath`**：向上遍历只需保证边界字符串比较一致，不要求逐层解析符号链接；`pathResolve` 为纯字符串计算，无额外磁盘 I/O，也不会因中间路径不存在或权限不足而抛错，与既有非 realpath 遍历语义兼容。
- **对返回路径的影响**：Windows 下返回值统一为平台规范反斜杠绝对路径（与既有 `globUp` 经 `Glob.scan` 返回的风格一致）；下游 `Config` 仅用 `path.basename` / `path.dirname` / `loadFile` 消费，完全兼容。
- **非 Windows 零回归**：`windowsPath` 在非 Windows 原样返回；`pathResolve` 仅将相对路径转为绝对路径并归一化 `.` / `..`，消除了相对 `start` 与绝对 `stop` 混用时同样无法命中边界的隐患。

## 4. 测试设计

1. **`filesystem.test.ts`（Windows 条件用例）**：
   - 在 scoped 临时目录下构造三层结构：`outer/`（放置上级标记 `marker` / `outside.md`）→ `outer/project/`（项目根 `stop`）→ `outer/project/sub/`（`start`）。
   - 将 `start` 转为正斜杠字符串，`stop` 保持平台原生反斜杠。
   - 分别调用 `findUp("marker", start, stop)`、`up({ targets: ["marker"], start, stop })`、`globUp("*.md", start, stop)`，断言结果为空数组，证明未越过项目根读取 `outer/` 中的标记。
2. **`config.test.ts`（Windows 条件集成用例）**：
   - 构造 `outer/.novel` 与 `outer/project/sub`，项目根 `outer/project` 内无 `.novel` 与配置文件。
   - 以正斜杠 `directory`（`outer/project/sub`）和反斜杠 `projectDirectory`（`outer/project`）构建 `testLayer`，断言 `config.entries()` 不包含自动装配的 `novel-writer-v2` 合成文档。
3. **练习器端到端验证**：
   - 增强 `v2.session.permission.create` 断言信息（输出实际 `effect`）。
   - 在本机 Windows 运行 `--start-at v2.pty.list --stop-at v2.session.permission.create` 快速区间及完整 `bun run test:httpapi`（coverage / auth / effect），确认 `read .env` 稳定返回 `ask`。

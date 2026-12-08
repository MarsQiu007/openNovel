# Design

## Context

现状与动机见 `proposal.md`。实现上有两条读取链共同依赖单页 `session.list`：

1. `packages/app/src/context/novel-queries.ts` 的 `useBoundNovelSessions` 并行读取书籍绑定与目录会话，把结果交给 `boundNovelSessions` 组树。切换器、自动回跳和按书会话记忆都消费该查询。
2. `packages/app/src/pages/novel/workspace-data.ts` 的 `findBoundNovelSession` 用同样的交集方式定位主线会话。`cancelGeneration` 与审批「查看评审」直接复用它；批注、驳回重写、导入整理/拆章、记忆移交、设定收件箱移交/一键整理均经 `sendNovelSessionInstruction` 间接复用它。

`bookSessionListParams = { limit: 1000 }` 只放大单页，没有读取 `cursor.next`。V2 Core 按 `time_created DESC, id DESC` 排序，长任务的子代理与后续新会话会把旧主会话推出首页。客户端组合函数收到完整数组时逻辑正确，缺陷发生在数组形成之前；因此现有 `boundNovelSessions` 纯函数测试不能覆盖本问题。

会话元数据存储在 Core 数据库，小说绑定存储在项目 `.novel/novel.db`。本设计不在两个 SQLite 数据库之间增加联表或新服务归属层。服务端已有稳定 cursor，`packages/app/src/context/global-sync/home-session-index.ts` 已有完整遍历同一会话分页契约的先例。

另有一个相邻契约缺口：Protocol 已公开 `roots`，cursor 也会携带它，但 Core `ListInput` 与 SQL 条件未实现该字段。现有 HttpApi 测试只断言 `roots: true` 请求成功且包含刚创建的根会话，没有创建子会话，因此无法发现过滤未生效。

目录膨胀还包含一条独立但会放大分页问题的后台链。`packages/plugin/src/tool-insight/organizer.ts` 在整理失败后保留 pending 并写入 `organize_status=failed`，但启动恢复又按 pending 全量入队；在线新证据也无条件入队。真实目录的 1513 条顶层 `insight-organizer` 会话只对应 46 个指纹，说明相同失败结论被反复执行，而不是存在 1513 个独立问题。`packages/core/src/plugin/session.ts` 创建内部会话后没有终态归档，purpose 注册表又仅用于进程内事件隔离，不能作为持久保留策略。

## Goals / Non-Goals

**Goals:**

- 用现有公开分页契约构造完整、原子的目录会话快照，任意数量的页面都不会静默截断归属候选。
- 让列表、回跳、记忆清理和主线定位只在完整快照成功后提交结果；分页失败保持既有错误与重试语义。
- 保留当前组树、归档过滤、绑定顺序、会话选择、空结果重试和实时失效行为。
- 用跨 1000 条边界的集成回归覆盖本次真实现场，并补齐 `roots` 的真实父子过滤测试。
- 阻断相同失败指纹的自动重试风暴，并让新建内部诊断会话在终态后退出未归档集合。

**Non-Goals:**

- 不在本变更新增按绑定 ID 批量查询、递归家族查询或小说会话专用端点。
- 不重构 `novel-live` 的事件订阅、首页会话索引或全局侧栏裁剪。
- 不引入 WorkRun 状态到归属过滤或指令优先级，不改变执行与恢复机制。
- 不调整公开 API 形状、数据库 schema、持久化按书状态格式或界面文案。
- 不自动清理既有历史会话，不改变普通写作子代理的归档与保留语义。

## Decisions

### D1：在 app 内实现共享的完整分页读取器

在 `packages/app/src/context/novel-queries.ts` 用一个可被 `useBoundNovelSessions` 与 `workspace-data.ts` 复用的读取器替换 `bookSessionListParams`。页大小保留 1000，但它只是传输批次大小，不再是结果总量上限。

读取器输入为首页前已固定的目录级 SDK 客户端、规范化后的目录和可选 `AbortSignal`，输出为完整的 V2 `Session.Info[]`。首页请求携带 `{ directory, limit: 1000, order: "desc" }`，后续请求在同一目录与 Location 上下文下携带 `cursor`；每页都传查询提供的 signal，使切书或查询失效能够取消后续页。后续页不得重新读取可变的 `sdk().directory` 或切换客户端，避免一次遍历跨 Location 拼出混合结果。

`useBoundNovelSessions` 的 `queryFn` 必须接收 TanStack Query 提供的 signal，并经 `loadBoundSessionsWithEmptyGuard` 传入每次 `fetchOnce`。空结果重试的等待也监听该 signal；中止后不再发起下一轮绑定或会话请求，不能只取消 HTTP 而让延迟重试继续运行。

选择该方案而非继续放大 limit，是因为任何固定总量都仍会复发；选择它而非 `roots: true`，是因为切换器还需要未绑定子代理后代，而且根会话自身也可能超过单页。

### D2：完整快照采用全有或全无提交

读取器只在分页完成后返回累计数组。出现以下任一情况时抛错，不返回累计的部分数组：

- 任一 HTTP/SDK 请求失败或响应缺少成功分页信封；
- `cursor.next` 为空、重复或形成循环；
- 查询被中止。

完整归属候选由绑定关系与全部会话页共同组成。绑定关系请求失败或响应不是有效数组时，调用方同样让整次查询失败，MUST NOT 用 `bindings ?? []` 或直接返回 `null` 把它转换为真实零绑定。

终止条件沿用现有 Home 分页读取器：当页数量小于页大小，或服务端不再提供 `cursor.next` 时完成；页数量恰好为页大小的末尾允许多拉一个空页来确认完成。当前 Server 会在非空短尾页上仍返回 `next`，因此「短页 + next」是正常尾页而不是异常；读取器记录已使用游标，避免服务端异常导致无限循环。

跨页重复会话 ID 按 ID 去重，保持首次出现顺序；这不改变 `boundNovelSessions` 的既有输入语义。缺页、请求失败与游标异常不得被转换为 `[]`，否则会再次触发空态和误建会话。

这里的「完整快照」与「原子」只指读取结果全有或全无、完成后一次性提交给消费方，不承诺会话库与小说绑定库之间的事务级同一瞬时视图。遍历期间的合法新增、删除、归档或绑定变化仍由既有实时失效触发下一次完整刷新。

备选方案「首页先返回、后续页后台补齐」被拒绝：它会让记忆清理和回跳再次消费不完整集合，违反原子性。

### D3：两条调用链接入同一读取器，但保留各自选择语义

- `useBoundNovelSessions` 的每次 `fetchOnce` 都完整读取会话页，完成后再 `adaptInfo` 并调用 `boundNovelSessions`。`loadBoundSessionsWithEmptyGuard`、query key、重试次数、重进重拉与实时失效保持不变。
- `findBoundNovelSession` 完整读取后沿用当前 `sessionList.find(...)` 候选顺序与过滤条件，不改成按 WorkRun、绑定顺序或活跃状态重排。
- 两条链路仍分别获取绑定关系，避免把 `useNovelClient` 与 `useNovel` 的上下文差异压进一个不符合现有作用域的客户端工厂；共享的是完整会话快照读取与失败语义。
- 删除 `bookSessionListParams` 及其全部引用，不保留兼容性的单页旧路径。

因此 `workspace-frame` 的回跳与记忆清理无需新增第二套守卫：它们只消费 TanStack Query 的 `success` 数据，部分页失败会进入 `error`，现有逻辑已经跳过记忆结算与回跳。新增回归必须证明「首页有其他会话、后续页失败」也遵守该状态边界。

### D4：空结果与真实失败保持分离

完整遍历成功但组合结果为空时，仍走现有限次空结果重试；达到既有次数后才确认空态。完整遍历失败时不进入空结果守卫的成功分支，而是交给查询错误重试与手动重试。

`findBoundNovelSession` 在完整遍历成功后仍按既有规则返回候选或 `null`，所以真实无可用会话仍可懒创建；分页失败则异常向外传播，`sendNovelSessionInstruction` 不会进入创建分支，审批驳回仍由现有 catch 保留驳回结果并提示指令失败。

本设计不新增「永久加载」状态，也不把所有有绑定但会话缺失的情况都视为暂时失败，以免已删除会话留下的陈旧绑定让书籍无法恢复空态。

### D5：保留现有实时失效节奏，先修正确性再评估专用查询

完整遍历会让一次 `bound-sessions` 刷新从 1 个请求变为 `ceil(目录会话数 / 1000)` 个请求，活动会话的内容轮询也可能触发它。本变更不并行改写 `novel-live`，避免同时引入「会话树不刷新」的生命周期回归；TanStack Query 继续负责在途请求去重与失效取消。D9 停止失败重试造成的新建，D10 让必要的新建内部会话退出未归档集合；两者都不会把既有历史行从数据库删除。

目录级 O(N) 读取是明确权衡。真实问题目录约 3068 条，对应 4 个轻量元数据页。若后续性能测量表明显著开销，再另建服务端按绑定家族查询；本变更不预设未经测量的缓存层或事件重构。

### D6：补齐 Core `roots` 过滤，但主链不依赖它

在 `packages/core/src/session.ts` 的 `ListInputBase` 增加可选 `roots`，当且仅当值为 `true` 时向现有 conditions 添加 `parent_id IS NULL`；`false` 与缺省均保持原行为。该字段已存在于 Protocol 和 cursor 编码，不需修改 Schema/Protocol、生成 SDK 或迁移数据库。

测试必须同时包含根会话和子会话：

- 缺省与 `roots: false` 均返回两者；
- `roots: true` 只返回根会话；
- 带 `roots: true` 翻页后，下一页仍保持过滤，不能被 cursor 丢失。

该修复防止后续维护者再次尝试旧方案时被静默无效果误导，但书内完整遍历仍读取根与子会话。

### D7：回归测试按机制分层，不只测组合函数

| 层级 | 必须覆盖的场景 | 证明内容 |
| --- | --- | --- |
| app 分页读取器单测 | 1001 条、页大小整数倍、空页、短尾页、跨页去重、空/重复/循环游标、缺失信封、后续页失败、signal 中止 | 无总量截断、无死循环、无部分成功 |
| app 绑定查询/主线定位单测 | 首页有其他归属会话且旧会话在第二页；第二页或绑定响应失败；真实空集合 | 列表与 `findBoundNovelSession` 都完整，失败不创建替代会话 |
| Core/HttpApi 契约测试 | 根与子会话、roots true/false/缺省、roots + cursor、小页连续翻页 | 服务端过滤及 cursor 契约真实生效 |
| plugin 整理队列测试 | 失败后重启、新证据、补充反馈、显式重新整理与旧成功/失败竞争、旧尝试等待父会话、崩溃 pending、两个实例竞争 | 失败关闭无自动重试，旧结果不覆盖新代次，手动恢复与真正崩溃恢复仍有效 |
| Core 后台宿主测试 | 成功、失败、取消、create 前失败/取消、归档失败 | 已创建内部会话终态归档，普通会话不受影响，取消不跳过收尾，归档错误不覆盖原结果 |
| Playwright 书内工作台回归 | 至少 1001 条轻量会话元数据，两个绑定主会话分居首页和后续页，后续页主会话带未完成 WorkRun | 真实 HTTP 查询、切换器、记忆恢复与回跳整链正确 |
| Playwright 失败回归 | 首页成功、第二页失败 | 原记忆保留、无错误回跳、无懒创建、不展示部分成功列表 |

Playwright 的 1001 条数据只作为分页元数据，不创建消息、provider turn 或 1001 个可见 DOM 节点。无关会话不属于该书，切换器最终仍只渲染少量归属项。分页夹具按测试局部覆盖 `/api/session`，不改变共享 mock server 的默认行为。

现有「列表超过默认分页窗口（>50 条）」纯组合测试可以保留作为组树回归，但不得再被描述为分页修复证据。

### D8：关联面核查与验收

实现时 grep 并核对以下消费方：

- `findBoundNovelSession` 直接调用方：取消生成、审批「查看评审」；
- `sendNovelSessionInstruction` 全部调用方：批注执行、驳回重写、导入 AI 整理、导入 AI 拆章、记忆卡移交、设定审阅备注移交与设定一键整理；
- `bound-sessions` query：切换器、自动回跳、按书会话记忆、活动子代理展示；
- `roots`：现有 HttpApi SDK 用例、HttpApi exercise 的 query 编码、cursor 编解码；
- 工具改进整理：采集器自动入队、主动 record/supplement、显式 reorganize、启动 recoverOnce、跨实例 organize/document 锁与执行代次；
- 内部后台宿主：organize/retest 的成功、失败、取消与 create 前失败/取消路径，purpose 事件隔离与终态归档不得互相替代；
- 共享常量与 mock：`bookSessionListParams` 必须无残留，新增分页 mock 不得让既有单页测试意外变成多页。

人工验收直接使用本次真实目录：重新打开《堕落系统》和《堕落天使之不归路》，确认原主会话重新出现；打开《堕落系统》原队列会话，确认 91 个未完成单元仍可读取。不得通过手工解归档、改绑定、删新会话或重启任务来制造通过结果。

### D9：工具改进整理采用持久失败关闭，显式操作才能解锁

沿用现有问题文档的 `organize_status`，并新增可选 `organize_revision`（非负整数，缺失视为 0）区分显式重新整理前后的执行代次。旧文档无需迁移，首次正常写回时自然带上该字段：

- `recordOrganizeFailure` 继续保留 pending 并写入 `failed`，表示证据未丢，但自动执行已停止。
- 启动恢复的 `listPendingFingerprints` 排除 `failed`；在线采集器、record/supplement 即使继续入队，`runOrganize` 也必须在发车前拒绝 `failed`，因此新证据只落盘，不产生会话或模型请求。
- 在 `organizeUnderLock` 的同指纹 organize 锁内、调用模型工作前重读状态。若另一实例已写入 `failed`，当前实例以 `failed-closed` 无操作结束，不创建会话，也不再调用 `recordOrganizeFailure` 覆盖原失败原因；这里不是事后的 document 锁守卫，否则模型请求已经发出。
- 所有会把本次尝试标记为 `failed` 的预检、模型、输出或提交收尾，都必须在对应 organize 锁仍持有时完成，不能释放锁后才在外层 catch 补写。这样新证据在旧失败收尾期间入队时，下一次发车仍会先看到持久 `failed`，不会从锁释放与失败写入之间的窗口穿过去。
- 每次尝试在 organize 锁内读取并固定 revision；成功提交与 `recordOrganizeFailure` 都必须在 document 锁内比较该 revision。若显式重新整理已推进 revision，返回 `superseded` 无操作，旧成功不得搬移新 pending/替换新段落，旧失败不得写入 `failed` 或覆盖新错误状态。新证据不推进 revision，因此旧失败仍会把包括新证据在内的 pending 失败关闭。`failed-closed` 与 `superseded` 都必须绕过通用失败收尾，不能再调用 `recordOrganizeFailure`。
- 显式 `tool_insight(action="reorganize")` 继续通过 `requestReorganize` 把状态复位为 `pending`、清空当前失败原因并入队，同时在 document 锁内原子推进 revision，成为唯一的主动解锁入口。它不获取 organize 锁、不等待旧模型尝试落定；新尝试经既有同指纹串行泵等待旧尝试释放执行权后开始，复位失败则不入队。
- 被取消或崩溃时尚未写入 `failed` 的 pending 仍由 `recoverOnce` 恢复；成功已 organized 的证据不重复整理。

不能让重新整理改为等待 organize 锁：旧尝试可能在持有该锁时等待父会话落定，而父会话正在执行重新整理工具，若工具再等待同一把锁会形成环等待。revision 使旧结果可识别并无害化，配合「失败收尾持有 organize 锁、重新整理只拿 document 锁」既关闭跨实例旧写与失败收尾竞态，也避免这个生命周期死锁。若整理锁本身不可用且无法取得本次 revision/写入失败结论，则仍按未终态 pending 处理，不伪装成已失败关闭。

不采用固定时间退避或自动最大重试次数：它们仍会在永久 401 下持续消耗请求并累积会话。工具改进日志是辅助诊断能力，失败后等待用户修正配置并显式重试更符合现有失败关闭原则。

### D10：宿主在内部后台会话终态执行定向归档

在 `packages/core/src/plugin/session.ts` 的 `startBackground` 生命周期内记录 Session 是否已成功 create。create 后的成功、失败与取消 exit 都对预分配的该 Session ID 调用既有 `session.update(archived=...)`；create 前校验失败不产生更新。归档作为不可被同次取消再次中断的退出收尾，在 `handle.done` 发布原执行结果前完成；归档错误被单独捕获并告警，不能阻止 done/cancel 落定。由此成功、admission/执行/结果读取失败，以及 create 后任一阶段取消都有确定路径，create 前取消或失败仍不写归档。

归档只针对 `startBackground` 自己创建的内部 ID，不沿 parentID 级联，不复用普通会话的级联归档。会话、消息和诊断文件均保留，只有 `time_archived` 改变；purpose 注册表继续负责进程内事件隔离，不被拿来代替持久归档。

归档写入失败 SHALL 记录警告，MUST NOT 把原成功结果改成失败、把原失败改成成功或阻断取消；最终诊断结果仍以执行与问题文档落盘为准。既有历史内部会话不做批量归档，避免按 agent 名称猜测历史用途；D1 的完整分页保证这些记录不会继续造成书内会话丢失。

普通 `subagent` 工具创建的 `cutter/cleaner` 等子会话不经过 `startBackground`，因此不受该终态归档影响。

## Risks / Trade-offs

- [完整遍历增加活动目录的请求量与响应体] → 页大小固定为传输批次，依赖现有查询去重；保留测量后再做服务端家族查询的演进路径，不在本变更叠加事件重构。
- [翻页期间有会话或绑定创建、删除、归档、改绑] → 依赖现有 SSE/轮询失效触发下一次完整刷新；单次结果只在全部页成功后提交，不用总条数猜测是否完整，也不伪装成跨库事务快照。
- [异常服务端反复返回相同 cursor] → 记录游标并失败，不无限请求、不返回部分数组。
- [1001 条测试数据拖慢 CI] → 只构造元数据，不运行模型与消息时间线；共享组树和分页读取器使用更小的确定性页夹具，跨 1000 边界只保留必要集成用例。
- [`roots` 行为变化影响未知调用方] → 仅 `true` 新增过滤，缺省/false 不变；补 cursor 与父子契约测试，并 grep 全部调用方。
- [完整读取失败后用户暂时不能新建会话] → 这是防止误建替代会话的有意行为；保留自动与手动重试，网络或服务恢复后原有创建流程不变。
- [失败关闭后暂时性故障不会自动恢复] → 这是避免永久故障重试风暴的有意选择；界面/工具已有显式重新整理入口，测试保证一次操作只解锁一次。
- [问题文档增加整理代次] → 采用可选非负整数且缺失为 0，旧文件无需迁移；用它让旧成功/失败安全失效，而不是让重新整理等待可能正在等父会话的旧尝试。
- [内部会话归档后不再出现在默认未归档列表] → 这是内部诊断记录的预期边界；消息与文件不删除，普通写作子代理不受影响。
- [历史 1513 条内部会话仍在数据库中] → 本变更不猜测用途批量改写；完整遍历先恢复正确性，历史清理与配额另案设计。

## Migration Plan

无数据迁移。App 的完整分页读取、Core `roots` 修复、plugin 失败关闭与内部终态归档彼此不依赖，可按实现提交拆分发布。升级后既有隐藏会话在下一次完整查询成功时自然恢复可见，既有 `paused` WorkRun 保持暂停；已失败问题不再自动重试，历史会话保持原归档状态。

回滚只需还原对应实现提交；没有写入格式、持久化缓存或数据库状态需要反向清理。回滚到旧 App 会重新暴露固定 1000 条截断风险，但不会损坏数据。

## Open Questions

无。

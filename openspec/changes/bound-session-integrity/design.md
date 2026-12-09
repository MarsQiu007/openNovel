# Design

## Context

现状与动机见 `proposal.md`。实现上有两条读取链共同依赖单页 `session.list`：

1. `packages/app/src/context/novel-queries.ts` 的 `useBoundNovelSessions` 并行读取书籍绑定与目录会话，把结果交给 `boundNovelSessions` 组树。切换器、自动回跳和按书会话记忆都消费该查询。
2. `packages/app/src/pages/novel/workspace-data.ts` 的 `findBoundNovelSession` 用同样的交集方式定位主线会话。`cancelGeneration` 与审批「查看评审」直接复用它；批注、驳回重写、导入整理/拆章、记忆移交、设定收件箱移交/一键整理均经 `sendNovelSessionInstruction` 间接复用它。

`bookSessionListParams = { limit: 1000 }` 只放大单页，没有读取 `cursor.next`。V2 Core 按 `time_created DESC, id DESC` 排序，长任务的子代理与后续新会话会把旧主会话推出首页。客户端组合函数收到完整数组时逻辑正确，缺陷发生在数组形成之前；因此现有 `boundNovelSessions` 纯函数测试不能覆盖本问题。

会话元数据存储在 Core 数据库，小说绑定存储在项目 `.novel/novel.db`。本设计不在两个 SQLite 数据库之间增加联表或新服务归属层。服务端已有稳定 cursor，`packages/app/src/context/global-sync/home-session-index.ts` 已有完整遍历同一会话分页契约的先例。

另有一个相邻契约缺口：Protocol 已公开 `roots`，cursor 也会携带它，但 Core `ListInput` 与 SQL 条件未实现该字段。现有 HttpApi 测试只断言 `roots: true` 请求成功且包含刚创建的根会话，没有创建子会话，因此无法发现过滤未生效。

目录膨胀还包含一条独立但会放大分页问题的后台链。`packages/plugin/src/tool-insight/organizer.ts` 在整理失败后保留 pending 并写入 `organize_status=failed`，但启动恢复又按 pending 全量入队；在线新证据也无条件入队。真实目录的 1513 条顶层 `insight-organizer` 会话只对应 46 个指纹，说明相同失败结论被反复执行，而不是存在 1513 个独立问题。`packages/core/src/plugin/session.ts` 创建内部会话后没有终态归档，purpose 注册表又仅用于进程内事件隔离，不能作为持久保留策略。

普通 `packages/core/src/tool/subagent.ts` 子会话也没有终态归档。该工具允许用 `sessionID` 续用旧子会话，支持前台/后台执行及崩溃恢复，因此不能把一次 `resume` 返回或会话暂时 idle 当作任务完成；后台结果还须先经 `SubagentCompletion.deliver` 可靠写入父会话。当前 `deliver` 在通知 admitted 后立即 `completeBackground`，若不拆分通知与清账就无法插入可靠归档；`started_at` 又只是毫秒时间戳，不能证明同一会话连续作业的代次唯一。嵌套场景中，若先归档父会话而仍有活动后代，现有 `boundNovelSessions` 会因祖先行链断开而遮住这些后代。

## Goals / Non-Goals

**Goals:**

- 用现有公开分页契约构造完整、原子的未归档目录会话快照，任意数量的页面都不会静默截断归属候选；终态归档后后续扫描量随之下降。
- 让列表、回跳、记忆清理和主线定位只在完整快照成功后提交结果；分页失败保持既有错误与重试语义。
- 保留当前组树、归档过滤、绑定顺序、会话选择、空结果重试和实时失效行为。
- 用跨 1000 条边界的集成回归覆盖本次真实现场，并补齐 `roots` 的真实父子过滤测试。
- 阻断相同失败指纹的自动重试风暴，并让新建内部诊断会话在终态后退出未归档集合。
- 让普通子代理在明确作业终态后退出未归档树，同时保留消息、当前阅读与后续续用能力。

**Non-Goals:**

- 不在本变更新增按绑定 ID 批量查询、递归家族查询或小说会话专用端点。
- 不重构 `novel-live` 的事件订阅、首页会话索引或全局侧栏裁剪。
- 不引入 WorkRun 状态到归属过滤或指令优先级，不改变 WorkRun 状态机、执行与自动恢复语义；归档资格只读取既有 `current()` 状态，显式恢复仅增加可见性补偿。
- 不改变既有公开查询参数与数据库 schema 的缺省语义，不调整持久化按书状态格式或界面文案；仅增量增加可选 `archived` 查询字段及相应生成物。
- 不自动清理既有历史会话，不自动归档主会话，不引入保留期物理删除。

## Decisions

### D1：在 app 内实现共享的完整分页读取器

在 `packages/app/src/context/novel-queries.ts` 用一个可被 `useBoundNovelSessions` 与 `workspace-data.ts` 复用的读取器替换 `bookSessionListParams`。页大小保留 1000，但它只是传输批次大小，不再是结果总量上限。

读取器输入为首页前已固定的目录级 SDK 客户端、规范化后的目录和可选 `AbortSignal`，输出为完整的 V2 `Session.Info[]`。首页请求携带 `{ directory, limit: 1000, order: "desc", archived: false }`，后续请求在同一目录与 Location 上下文下携带 `cursor`（其中已固化 `archived:false` 与首页 `limit`）；每页都传查询提供的 signal，使切书或查询失效能够取消后续页。后续页不得重新读取可变的 `sdk().directory` 或切换客户端，避免一次遍历跨 Location 拼出混合结果。真实 HTTP 验收发现旧 cursor 丢弃 limit 会让续页退回服务端默认 50 条，因此 Protocol 必须把 limit 固化进 cursor，Server 在续页仅携带 cursor 时读取该值；旧 cursor 没有 limit 时仍按默认 50 兼容。

`useBoundNovelSessions` 的 `queryFn` 必须接收 TanStack Query 提供的 signal，并经 `loadBoundSessionsWithEmptyGuard` 传入每次 `fetchOnce`。空结果重试的等待也监听该 signal；中止后不再发起下一轮绑定或会话请求，不能只取消 HTTP 而让延迟重试继续运行。

选择该方案而非继续放大 limit，是因为任何固定总量都仍会复发；选择它而非 `roots: true`，是因为切换器还需要未绑定子代理后代，而且根会话自身也可能超过单页。

### D2：完整快照采用全有或全无提交

读取器只在分页完成后返回累计数组。出现以下任一情况时抛错，不返回累计的部分数组：

- 任一 HTTP/SDK 请求失败或响应缺少成功分页信封；
- `cursor.next` 为空字符串、重复或形成循环（`cursor.next` 缺省属正常完成，见下方终止条件——当前 Server 只在空页上省略它；非空页缺失或出现空串即视为服务端异常）；
- 查询被中止。

完整归属候选由绑定关系与全部未归档会话页共同组成。绑定关系请求失败或响应不是有效数组时，调用方同样让整次查询失败，MUST NOT 用 `bindings ?? []` 或直接返回 `null` 把它转换为真实零绑定。

现状阻碍该语义落地：`useNovel.listSessionBindings` 捕获全部异常并返回 `null`（novel-live 的绑定刷新依赖该尽力而为语义）。本变更把吞错移回真正需要尽力而为的调用方：`listSessionBindings` 改为如实抛出，novel-live 的绑定刷新在其调用点本地 catch 并保持现有「失败跳过本轮刷新」行为，`findBoundNovelSession` 因此获得失败可见的绑定读取——不新增 strict 变体、不改换客户端工厂。

终止节奏沿用现有 Home 分页读取器并增加严格信封校验：空页且无 `cursor.next` 正常完成；在 cursor 固定首页 limit 后，当前 Server 的非空短尾页仍返回 `next`，属于正常尾页并可完成；满页携带新 `next` 时继续，页数量恰好为页大小的真实末尾允许多拉一个空页确认。任何非空页缺失 `next`、空串、重复或循环都先按异常失败，不能被短页分支吞成正常完成；读取器记录已使用游标，避免无限请求。

跨页重复会话 ID 按 ID 去重，保持首次出现顺序；这不改变 `boundNovelSessions` 的既有输入语义。缺页、请求失败与游标异常不得被转换为 `[]`，否则会再次触发空态和误建会话。

这里的「完整快照」与「原子」只指读取结果全有或全无、完成后一次性提交给消费方，不承诺会话库与小说绑定库之间的事务级同一瞬时视图。遍历期间的合法新增、删除、归档或绑定变化仍由既有实时失效触发下一次完整刷新。

备选方案「首页先返回、后续页后台补齐」被拒绝：它会让记忆清理和回跳再次消费不完整集合，违反原子性。

### D3：两条调用链接入同一读取器，但保留各自选择语义

- `useBoundNovelSessions` 的每次 `fetchOnce` 都完整读取会话页，完成后再 `adaptInfo` 并调用 `boundNovelSessions`。`loadBoundSessionsWithEmptyGuard`、query key、重试次数、重进重拉与实时失效保持不变。
- `findBoundNovelSession` 完整读取后沿用当前 `sessionList.find(...)` 候选顺序与过滤条件，不改成按 WorkRun、绑定顺序或活跃状态重排。
- 两条链路仍分别获取绑定关系，避免把 `useNovelClient` 与 `useNovel` 的上下文差异压进一个不符合现有作用域的客户端工厂；共享的是完整会话快照读取与失败语义（含 D2 的绑定读取吞错调整）。
- 删除 `bookSessionListParams` 及其全部引用，不保留兼容性的单页旧路径。

因此 `workspace-frame` 的回跳与记忆清理无需新增第二套守卫：它们只消费 TanStack Query 的 `success` 数据，部分页失败会进入 `error`，现有逻辑已经跳过记忆结算与回跳。新增回归必须证明「首页有其他会话、后续页失败」也遵守该状态边界。

### D4：空结果与真实失败保持分离

完整遍历成功但组合结果为空时，仍走现有限次空结果重试；达到既有次数后才确认空态。完整遍历失败时不进入空结果守卫的成功分支，而是交给查询错误重试与手动重试。

`findBoundNovelSession` 在完整遍历成功后仍按既有规则返回候选或 `null`，所以真实无可用会话仍可懒创建；分页失败则异常向外传播，`sendNovelSessionInstruction` 不会进入创建分支，审批驳回仍由现有 catch 保留驳回结果并提示指令失败。两个没有既有错误通道的直接调用方（取消生成、审批「查看评审」）把定位失败按「本次操作未执行」处理：不作用于任何候选，经既有 toast 通道给出轻量失败提示并保持当前路由；取消路径对 interrupt 自身的静默 catch 保留现状。

本设计不新增「永久加载」状态，也不把所有有绑定但会话缺失的情况都视为暂时失败，以免已删除会话留下的陈旧绑定让书籍无法恢复空态。

### D5：保留现有实时失效节奏，按未归档集合衡量读取成本

完整遍历会让一次 `bound-sessions` 刷新从 1 个请求变为 `max(1, ceil(目录未归档会话数 / 1000))` 个请求，活动会话的内容轮询也可能触发它。本变更不并行改写 `novel-live` 的事件订阅与生命周期，避免同时引入「会话树不刷新」的回归（D2 的 `listSessionBindings` 吞错调整只在绑定刷新调用点本地 catch、行为不变；D11 的 `archived` 定向失效是失效规则内的窄改，均非订阅重构）；TanStack Query 继续负责在途请求去重与失效取消。D9 停止失败重试造成的新建，D10/D11 让终态内部会话与普通子代理退出未归档集合；`archived:false` 使这些终态记录不再占用后续书内分页，历史行仍保留供审计。

初始目录级成本为 O（历史未归档会话数），真实问题目录约 3068 条，对应 4 个轻量元数据页。本变更不批量改写这 3068 条历史记录，因此不能宣称升级后立即减少历史扫描；它保证新的终态记录会退出后续扫描，长期未归档集合不再随正常子代理数量单调膨胀。若后续性能测量仍表明显著开销，再另建服务端按绑定家族查询。

### D6：补齐 `roots` 并新增 `archived` 过滤，主链只依赖后者

在 `packages/core/src/session.ts` 的 `ListInputBase` 增加可选 `roots` 与 `archived`：`roots:true` 添加 `parent_id IS NULL`，`roots:false` 与缺省不增加父子条件；`archived:true` 只取 `time_archived IS NOT NULL`，`archived:false` 只取 `time_archived IS NULL`，缺省保持两种状态都返回。书内读取器使用 `archived:false`，不使用 `roots`，因为仍需未绑定子代理后代。

`roots` 已存在于 Protocol 与 cursor；`archived` 需要在 `packages/protocol/src/groups/session.ts` 的 `SessionsQueryFields` 增加同名可选布尔字段，现有 `withCursor` 会自动把它固化进游标。完成 Protocol 修改后在 `packages/client` 运行 `bun run generate`，不手改 `src/generated` 或 `src/generated-effect`，不改变其他调用方缺省行为。

测试必须同时包含根/子及归档/未归档会话：分别验证 `roots` 与 `archived` 的 true、false、缺省语义，验证两过滤条件组合，以及小页连续翻页后过滤仍保持。App 分页读取器还须断言首页带 `archived:false`、后续页只传 cursor 且不意外丢失过滤。

### D7：回归测试按机制分层，不只测组合函数

| 层级 | 必须覆盖的场景 | 证明内容 |
| --- | --- | --- |
| app 分页读取器单测 | 1001 条、页大小整数倍、空页、短尾页、跨页去重、空串/重复/循环游标、缺失信封、后续页失败、signal 中止 | 无总量截断、无死循环、无部分成功 |
| app 绑定查询/主线定位单测 | 首页有其他归属会话且旧会话在第二页；第二页或绑定响应失败；真实空集合 | 列表与 `findBoundNovelSession` 都完整，失败不创建替代会话 |
| Core/HttpApi 契约测试 | 根/子与归档/未归档会话、roots/archived true/false/缺省、组合过滤 + cursor、小页连续翻页 | 服务端过滤及 cursor 契约真实生效，生成 SDK 与协议一致 |
| plugin 整理队列测试 | 失败后重启、新证据、补充反馈、未确认/已确认重新整理、旧成功/失败竞争、旧尝试等待父会话、崩溃 pending、两个实例竞争 | 失败关闭无自动重试，AI 不能自行解锁，旧结果不覆盖新代次，手动恢复与真正崩溃恢复仍有效 |
| Core 后台宿主测试 | 成功、失败、取消、create 前失败/取消、归档失败 | 已创建内部会话终态归档，普通会话不受影响，取消不跳过收尾，归档错误不覆盖原结果 |
| Core 普通子代理测试 | 前台/后台/恢复终态、同毫秒连续代次、通知→归档→清账崩溃重放、延期后重启、WorkRun.current、未归档/待交付/活动后代、后代归档失败、新建/恢复后代竞态、手动解归档、祖先链与续用失败补偿、身份不可解析、归档失败 | 明确完成才归档，延期不丢重评依据，未完成任务与祖先链不隐藏，旧收尾不覆盖新工作 |
| Playwright 书内工作台回归 | 至少 1001 条轻量会话元数据，两个绑定主会话分居首页和后续页，后续页主会话带未完成 WorkRun | 真实 HTTP 查询、切换器、记忆恢复与回跳整链正确 |
| Playwright 失败回归 | 首页成功、第二页失败 | 原记忆保留、无错误回跳、无懒创建、不展示部分成功列表 |
| Playwright 子代理归档回归 | 完成子代理、pinned 当前路由、未绑定后代 archived/archived:null、活动后代、续用/WorkRun 恢复 | 完成项实时移除，当前阅读不跳走/not-found，续用实时恢复可见 |

Playwright 的 1001 条数据只作为分页元数据，不创建消息、provider turn 或 1001 个可见 DOM 节点。无关会话不属于该书，切换器最终仍只渲染少量归属项。分页夹具按测试局部覆盖 `/api/session`，不改变共享 mock server 的默认行为。

现有「列表超过默认分页窗口（>50 条）」纯组合测试可以保留作为组树回归，但不得再被描述为分页修复证据。

### D8：关联面核查与验收

实现时 grep 并核对以下消费方：

- `findBoundNovelSession` 直接调用方：取消生成、审批「查看评审」（定位失败按 D4 处理：不作用于候选并经 toast 反馈）；
- `sendNovelSessionInstruction` 全部调用方：批注执行、驳回重写、导入 AI 整理、导入 AI 拆章、记忆卡移交、设定审阅备注移交与设定一键整理；
- `bound-sessions` query：切换器、自动回跳、按书会话记忆、活动子代理展示；
- `roots`/`archived`：现有 HttpApi SDK 用例、HttpApi exercise 的 query 编码、cursor 编解码与 Client 生成物；
- 工具改进整理：采集器自动入队、主动 record/supplement、reorganize 的宿主逐次确认与显式解锁、启动 recoverOnce、跨实例 organize/document 锁与执行代次；
- 内部后台宿主：organize/retest 的成功、失败、取消与 create 前失败/取消路径，purpose 事件隔离与终态归档不得互相替代；
- 普通子代理宿主：前台/后台/恢复终态、完成通知与清账拆分、凭 ID 续用、新建/恢复嵌套后代、同子会话新旧代次与手动解归档，以及当前正在阅读已归档子会话的路由行为；
- 书内归档实时性：未绑定后代的归档/解除归档元数据事件必须定向失效 `bound-sessions`；pinned 当前路由在归档缓存清理后仍须保留或重取完整 lineage 与消息，删除事件语义不变；
- 共享常量与 mock：`bookSessionListParams` 必须无残留，新增分页 mock 不得让既有单页测试意外变成多页。

人工验收直接使用本次真实目录：重新打开《堕落系统》和《堕落天使之不归路》，确认原主会话重新出现；打开《堕落系统》原队列会话，确认实施验收前重新只读记录的未完成单元数与暂停状态仍可读取（若现场未变，基线为 91 个单元）。不得通过手工解归档、改绑定、删新会话或重启任务来制造通过结果。

### D9：工具改进整理采用持久失败关闭，显式操作才能解锁

沿用现有问题文档的 `organize_status`，并新增可选 `organize_revision`（非负整数，缺失视为 0）区分显式重新整理前后的执行代次。旧文档无需迁移，首次正常写回时自然带上该字段：

- `recordOrganizeFailure` 继续保留 pending 并写入 `failed`，表示证据未丢，但自动执行已停止。
- 启动恢复的 `listPendingFingerprints` 排除 `failed`；在线采集器、record/supplement 即使继续入队，`runOrganize` 也必须在发车前拒绝 `failed`，因此新证据只落盘，不产生会话或模型请求。
- 在 `organizeUnderLock` 的同指纹 organize 锁内、调用模型工作前重读状态。若另一实例已写入 `failed`，当前实例以 `failed-closed` 无操作结束，不创建会话，也不再调用 `recordOrganizeFailure` 覆盖原失败原因；这里不是事后的 document 锁守卫，否则模型请求已经发出。
- 所有会把本次尝试标记为 `failed` 的预检、模型、输出或提交收尾，都必须在对应 organize 锁仍持有时完成，不能释放锁后才在外层 catch 补写。这样新证据在旧失败收尾期间入队时，下一次发车仍会先看到持久 `failed`，不会从锁释放与失败写入之间的窗口穿过去。
- 每次尝试在 organize 锁内读取并固定 revision；成功提交与 `recordOrganizeFailure` 都必须在 document 锁内比较该 revision。若显式重新整理已推进 revision，返回 `superseded` 无操作，旧成功不得搬移新 pending/替换新段落，旧失败不得写入 `failed` 或覆盖新错误状态。新证据不推进 revision，因此旧失败仍会把包括新证据在内的 pending 失败关闭。`failed-closed` 与 `superseded` 都必须绕过通用失败收尾，不能再调用 `recordOrganizeFailure`。
- `tool_insight(action="reorganize")` 必须先经宿主在原会话发起不可保存为 always 权限的逐次系统确认，展示目标指纹及将创建一次后台整理/模型请求的含义；确认前不得修改 revision、状态或 pending，也不得入队。AI 调用工具、工具描述中的“用户主动”字样、权限 `ask` 自动放行及插件自我声明均不算确认。宿主可复用 QuestionV2 增加窄确认通道，不复用仅服务隔离复测授权的执行令牌。用户拒绝或宿主确认能力未装配时保持原失败状态与原因。
- 确认后才通过 `requestReorganize` 把状态复位为 `pending`、清空当前失败原因并入队，同时在 document 锁内原子推进 revision，成为唯一的主动解锁入口。它不获取 organize 锁、不等待旧模型尝试落定；新尝试经既有同指纹串行泵等待旧尝试释放执行权后开始，复位失败则不入队。
- 被取消或崩溃时尚未写入 `failed` 的 pending 仍由 `recoverOnce` 恢复；成功已 organized 的证据不重复整理。

不能让重新整理改为等待 organize 锁：旧尝试可能在持有该锁时等待父会话落定，而父会话正在执行重新整理工具，若工具再等待同一把锁会形成环等待。revision 使旧结果可识别并无害化，配合「失败收尾持有 organize 锁、重新整理只拿 document 锁」既关闭跨实例旧写与失败收尾竞态，也避免这个生命周期死锁。若整理锁本身不可用且无法取得本次 revision/写入失败结论，则仍按未终态 pending 处理，不伪装成已失败关闭。

不采用固定时间退避或自动最大重试次数：它们仍会在永久 401 下持续消耗请求并累积会话。工具改进日志是辅助诊断能力，失败后等待用户修正配置并显式重试更符合现有失败关闭原则。

### D10：宿主在内部后台会话终态执行定向归档

在 `packages/core/src/plugin/session.ts` 的 `startBackground` 生命周期内记录 Session 是否已成功 create。create 后的成功、失败与取消 exit 都对预分配的该 Session ID 调用既有 `session.update(archived=...)`；create 前校验失败不产生更新。归档作为不可被同次取消再次中断的退出收尾，在 `handle.done` 发布原执行结果前完成；归档错误被单独捕获并告警，不能阻止 done/cancel 落定。由此成功、admission/执行/结果读取失败，以及 create 后任一阶段取消都有确定路径，create 前取消或失败仍不写归档。

归档只针对 `startBackground` 自己创建的内部 ID，不沿 parentID 级联，不复用普通会话的级联归档。会话、消息和诊断文件均保留，只有 `time_archived` 改变；purpose 注册表继续负责进程内事件隔离，不被拿来代替持久归档。

归档写入失败 SHALL 记录警告，MUST NOT 把原成功结果改成失败、把原失败改成成功或阻断取消；最终诊断结果仍以执行与问题文档落盘为准。既有历史内部会话不做批量归档，避免按 agent 名称猜测历史用途；D1 的完整分页保证这些记录不会继续造成书内会话丢失。

普通 `subagent` 工具创建的 `cutter/cleaner` 等子会话不经过 `startBackground`，因此不受该终态归档影响。

### D11：普通子代理按唯一作业代次终态归档，续用时恢复祖先链

不采用「idle 即归档」或固定时间清理。以 `BackgroundJob` 的子代理作业代次为单位，只有 `completed`、`error`、`cancelled` 才是归档候选；一次 provider turn、一次 `resume` 返回或暂时 idle 本身不构成完成。

- `started_at` 只是毫秒时间戳，不得再作为唯一代次。每次 start 生成内部不透明且真正唯一的 generation，前台/后台观察者、归档资格比较与通知去重都携带它；等待结果必须按 generation 等待或在 settle 时捕获该代次快照，禁止旧观察者事后只按 childSessionID 再查注册表而拿到新代次结果。后台持久恢复记录保存该 generation，升级前记录以唯一 notificationID 作为兼容代次。该标识属于内部作业记录，不改公开 Session/Protocol 形状或 SQLite 表结构。聚焦测试须固定 Clock 制造相同 `started_at` 的连续两代，证明旧观察者不能去重或归档新代次。
- 归档资格协调器放在 Location 作用域，与 `AgentV2`、`SessionWorkRun` 和 `SessionWorkRunRecovery` 同侧组合；全局 `BackgroundJob`/`SubagentJob` 不反向依赖 Location 服务。工具与 WorkRun 恢复复用当前 Location 的协调器；全局 `SessionRestart` 按持久 child location 经 `LocationServiceMap.get(...)` 获取。协调器或 agent 身份不可解析时按归档失败/资格未知处理，不猜测用途归档，也不阻断通知与原结果；不得捕获已销毁请求 Scope。
- 当前 `SubagentCompletion.deliver` 将通知 admitted 与 `completeBackground` 清账耦合，必须拆成「可靠写入父会话通知」与「确认清账」两步，或注入保证顺序的完成收尾。前台以工具结果交付为结果通道；后台及恢复统一执行「完成/失败/取消通知幂等 admitted → 按 generation 幂等归档 → 最后 completeBackground」。通知交付失败保留恢复记录，不先归档；清账前崩溃允许通知与归档幂等重放，归档不可重试失败只告警后可清账，避免永久恢复循环。`SubagentJob.notify`、`SessionRestart` 与既有重复投递测试全部改用同一顺序，不能只在某一个调用点插入归档。`SessionRestart` 既有 child/parent 缺失或 parentID 不匹配的不可恢复孤儿记录仍按现状清账并告警，不伪造通知已交付，也不归档无法确认身份的对象；该例外不得扩张到仍可恢复的临时通知失败。
- 延期不是归档失败。因活动/可恢复后代、未归档后代、待交付通知或 WorkRun active/paused 而暂不能归档时，协调器保留该 generation 的待归档依据，后台恢复记录不得随通知确认直接清除；后代或 WorkRun 后续终态及重启恢复会重评。需要跨重启的延期必须持久化，不能只留进程内协调器状态：前台结果已直接交付时记录 delivered 状态，重启只重评归档而不补发 synthetic 通知；后台则保留通知是否已 admitted 的状态，代次取代只允许跳过归档，绝不允许跳过尚未交付的旧结果。只有结果交付完成且归档成功、不可重试失败或 generation 已被新工作取代时才结束该代次的待归档状态。前台被 `block` 消费的近期历史不得被当成新的终态反复归档；没有待归档 generation 时，idle、consumed job 历史或 replay 不得推导归档资格。
- 手动解除一个已完成且已收尾 generation 的归档不会重新创建待归档依据，不得在后续无关家族事件中被同代次再次自动归档；该子会话的新 generation 终态才重新取得候选资格。手动解除归档的后代仍按当前可见状态阻断祖先，避免祖先链断开。
- 终态归档、续用、新后代创建与显式 WorkRun 恢复按会话家族短临界区串行并携带 generation；锁覆盖可见性、admission/wake、作业代次注册与资格检查，不包模型执行。新后代创建也必须进入该临界区，不能只保护后代恢复。旧代次晚到时发现 generation 已变化或会话重新活动必须跳过；后代启动/恢复与祖先资格检查同锁，防止检查后新后代刚启动、祖先却被归档。
- 家族发现与父链/后代遍历使用 visited 防护；父链成环、父会话缺失或跨 Location 无法确认同一家族时失败关闭并告警。活动/可恢复后代即使已被手动归档也阻止祖先自动归档；任何未归档后代同样阻断祖先。WorkRun 资格直接复用 `SessionWorkRun.current()`，active 与 paused 都阻止，complete 历史不阻止。子代理、后代或 WorkRun 的相关终态只调度去重后的异步重评，不在事件 publish 调用栈中重入家族锁，后代先归档、祖先再自底向上。
- 只自动归档由持久 parentID、agent 身份与具体子代理 generation 共同确认的普通子代理，主会话永不自动归档；不得只靠进程内 managed Set，也不得把其他父会话手工创建的子会话或历史 idle 会话误认为工具作业。
- 续用/恢复先完成现有权限与 parentID 归属校验，再解除目标及已归档普通子代理祖先的归档，主会话归档状态不变；随后才允许 WorkRun paused→active、输入 admission 与新 generation 注册。主会话未归档且原归属有效时，完整普通子代理祖先链重新进入书内未归档树；主会话已归档时不为追求树内可见而擅自解除它。非法跨父续用不得改变任何可见性。
- 可见性补偿记录所有被改变节点及各自原 `time_archived`，不是只记目标布尔值。新输入尚未 admission 或 WorkRun 尚未 wake 就失败时，按原值恢复全部被改变节点并保留原错误；新输入已持久化则保持目标及所需普通祖先未归档。恢复归档也失败只追加告警；WorkRun 既有 active→paused 补偿不回归，可见性恢复失败不得驱动队列唤醒。
- 归档只修改普通子会话自身 `time_archived`，不级联父会话或主会话，保留消息、工具结果和作业记录。不可重试归档失败只告警，不覆盖原终态、不阻断父会话通知；后续新代次或手动操作仍可恢复可见性。
- 当前正在查看的子会话即使被自动归档，路由仍保持可读，不自动跳走。归档缓存驱逐必须保留或立即重取 pinned 当前会话的 lineage 与消息，不能在 `createSessionLineage` 已 settled 后因缓存消失直接抛 not-found；删除事件仍按既有 not-found 处理。切换器不再把归档会话列为未归档子项，按书记忆按既有规则失效，离开后不自动回到该归档会话。
- `novel-live` 对标题更新继续按绑定 ID 过滤，但带 `archived` 字段的元数据变化必须对当前书的 `bound-sessions` 做定向失效，即使该 ID 是未绑定后代或此前已归档而不在旧树中；不能用全小说 broad invalidation 代替。续用使其重新进入未归档树，并重拉会话/书内树缓存；若续用的是当前路由，会话记忆也重新指向它。

备选「所有子会话 idle 即归档」会破坏续跑与后台通知；「仅成功归档」会让失败/取消记录持续堆积；「按保留期删除」会损失审计且不能表达确定终态，均不采用。

## Risks / Trade-offs

- [完整遍历增加活动目录的请求量与响应体] → 页大小固定为传输批次，查询只读取未归档记录，新终态归档会降低后续页数；历史未归档记录不批量改写，保留测量后再做服务端家族查询。
- [翻页期间有会话或绑定创建、删除、归档、改绑] → 依赖现有 SSE/轮询失效触发下一次完整刷新；单次结果只在全部页成功后提交，不用总条数猜测是否完整，也不伪装成跨库事务快照。
- [异常服务端反复返回相同 cursor] → 记录游标并失败，不无限请求、不返回部分数组。
- [1001 条测试数据拖慢 CI] → 只构造元数据，不运行模型与消息时间线；共享组树和分页读取器使用更小的确定性页夹具，跨 1000 边界只保留必要集成用例。
- [`roots`/`archived` 过滤影响未知调用方] → `roots` 仅 true 新增过滤，缺省/false 不变；`archived` 为可选增量，缺省仍返回全部状态。补组合过滤与 cursor 契约测试、重新生成 Client，并 grep 全部调用方。
- [完整读取失败后用户暂时不能新建会话] → 这是防止误建替代会话的有意行为；保留自动与手动重试，网络或服务恢复后原有创建流程不变。
- [失败关闭后暂时性故障不会自动恢复] → 这是避免永久故障重试风暴的有意选择；评价入口的重新整理增加逐次系统确认，测试保证未确认不解锁、一次确认只解锁一次。
- [问题文档增加整理代次] → 采用可选非负整数且缺失为 0，旧文件无需迁移；用它让旧成功/失败安全失效，而不是让重新整理等待可能正在等父会话的旧尝试。
- [内部会话归档后不再出现在默认未归档列表] → 这是内部诊断记录的预期边界；消息与文件不删除，普通写作子代理走 D11 的独立归档路径。
- [普通子代理终态归档与续用发生竞态] → 以真正唯一的 generation 和会话家族短临界区阻止旧完成/祖先归档隐藏新工作；续用恢复目标及所需普通祖先，不削弱 sessionID 续聊契约。
- [父子代理先后终态或 WorkRun 尚未完成] → 任何未归档后代与未完成 WorkRun 阻止祖先自动归档，后代成功归档或相关终态后重试父链；当前已打开归档子会话仍可读，不制造路由跳变。
- [后台通知、归档、清账之间崩溃] → 拆分通知与清账，恢复记录保持到最后一步，通知 ID 与归档均幂等；资格延期保留待归档依据，不可重试失败可清账并告警，避免丢失重评或永久重试风暴。
- [续用/恢复中途失败] → 未 admission/wake 时按节点恢复原归档时间，已 admission 时保留可见 pending；沿用 WorkRun 原状态补偿，不用归档错误覆盖原错误。手动解归档已收尾代次不会被无关事件重复归档。
- [历史 1513 条内部会话仍在数据库中] → 本变更不猜测用途批量改写；完整遍历先恢复正确性，历史清理与配额另案设计。

## Migration Plan

无 SQLite 数据迁移。App 的完整分页读取、Protocol/Client 的 `archived` 增量、Core 查询修复、plugin 失败关闭与两类终态归档可按实现提交拆分发布，但书内读取器使用的生成客户端必须先包含 `archived` 字段。升级后既有隐藏会话在下一次完整查询成功时自然恢复可见，既有 `paused` WorkRun 保持暂停；已失败问题不再自动重试，历史会话保持原归档状态。普通子代理只响应实施后的新终态迁移，不在启动 replay/history 扫描中批量归档旧完成记录；升级前已存在但仍在恢复的未交付后台作业除外，它们完成新交付后适用本规则。

回滚只需还原对应实现提交；新增可选问题文档字段与内部作业 generation 均向后兼容，旧后台记录以 notificationID 识别，无需反向清理或迁移。回滚到旧 App 会重新暴露固定 1000 条截断风险，但不会损坏数据。

## Open Questions

无。

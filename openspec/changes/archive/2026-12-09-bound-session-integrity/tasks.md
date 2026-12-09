# Tasks

> 实施依赖：先完成 2.1–2.3 的查询字段与 Client 生成，再接入 1.x 的 App 读取器；其余各组按依赖关系推进。

## 1. App 完整分页读取与主线定位

- [x] 1.1 实现共享目录未归档会话 cursor 读取器，首页固定 `archived:false`、后续页仅携带游标，覆盖 1001 条、页大小整数倍、空页、跨页去重、非空页缺失 next、空串/重复/循环游标、后续页失败、缺失分页信封与 signal 中止测试；在 `packages/app` 运行聚焦 `novel-queries` 测试，证明只在完整结束后返回数组且过滤不丢失。
- [x] 1.2 接入 `useBoundNovelSessions` 的完整读取器，把 query signal 透传分页与空结果重试等待，保留现有重试、query key、客户端归档过滤和子代理组树；用「首页已有归属会话、第二页仍有主会话与未绑定后代」测试验证列表完整，第二页或绑定响应失败时验证查询进入错误态而非部分成功，中止后不再发起空结果重试。
- [x] 1.3 接入 `findBoundNovelSession` 的完整读取器，固定本次 SDK/目录并保持既有候选顺序，更新 `workspace-data` 测试以覆盖后续页目标、真实空集合、绑定响应异常和后续页失败；验证后续页既有会话不触发创建，任一读侧异常不发送指令、不创建替代会话。落实绑定读取吞错调整：`listSessionBindings` 如实抛出、novel-live 绑定刷新调用点本地 catch 保持「失败跳过本轮」现状，并覆盖两侧行为的聚焦测试。
- [x] 1.4 穷举核对批注、驳回、取消、审批「查看评审」、导入整理/拆章、记忆移交、设定备注移交/一键整理全部直接与间接调用方，补充分页后续页复用与失败不误建/不误发测试，证明有既有错误通道的入口原样反馈、驳回状态不回滚，取消与查看评审不作用于部分候选且定位失败经既有 toast 通道反馈并保持当前路由；在 `packages/app` 运行相关单测。
- [x] 1.5 适配普通子代理归档后的书内缓存与实时失效：归档事件保留或重取 pinned 当前路由的 lineage/消息，未绑定后代的 archived/archived:null 定向失效 `bound-sessions`，续用当前路由时恢复按书记忆，删除事件仍走 not-found；补 `server-session`、`session-lineage`、`novel-live` 与 `workspace-frame` 聚焦测试，并在 `packages/app` 运行 `bun typecheck`。

## 2. 会话查询契约与 Core 会话终态归档

- [x] 2.1 补齐 Core `ListInput.roots` 并新增 `archived`，分别实现 roots true 的 `parent_id IS NULL`、archived true/false 的 `time_archived IS NOT NULL/IS NULL`，保持 roots false/缺省与 archived 缺省原行为；增加根/子、归档/未归档、组合过滤及 cursor 测试，在 `packages/core` 运行聚焦会话测试与 `bun typecheck`。
- [x] 2.2 在 Protocol 的 `SessionsQueryFields` 增加可选 `archived` 并确认 cursor 固化与公开 OpenAPI query 文档同步，扩展真实 HttpApi/SDK 回归，断言 roots/archived true、false、缺省及组合翻页均真实过滤，不再以“请求返回 200”代替行为断言；在 `packages/opennovel` 运行 `test/server/httpapi-sdk.test.ts` 与相关游标测试。
- [x] 2.3 在 `packages/client` 运行 `bun run generate` 重新生成 Client/SDK，核对仅产生 `archived` 查询字段及关联生成物 diff，运行 `bun run check:generated`、Client 聚焦测试与 `bun typecheck`，禁止手改生成目录。
- [x] 2.4 实现 `startBackground` 对已创建内部 ID 的成功、失败、取消终态归档，保证 create 前失败/取消不写归档、父会话不级联、取消不能跳过归档收尾、归档错误只告警且不覆盖原结果；在 `packages/core` 增加这五类路径及普通会话隔离测试并运行聚焦测试。
- [x] 2.5 为子代理作业引入不依赖 `started_at` 的唯一内部 generation 并兼容旧后台记录，拆分 `SubagentCompletion.deliver` 的通知持久化与 `completeBackground` 清账；实现 Location 作用域归档协调器及全局重启经 LocationServiceMap 的接线，统一前台/后台/恢复的通知→按代次幂等归档→最后清账顺序，补同毫秒连续代次、旧观察者跨代次仍取得原结果、清账前崩溃重放、不可恢复孤儿记录不伪造交付/归档、归档失败不覆盖原结果及依赖方向组合测试。
- [x] 2.6 实现普通子代理归档资格、延期状态与家族重评：复用 WorkRun.current，活动/可恢复及任何未归档后代阻断祖先并自底向上重试，延期保留待归档 generation 与后台恢复记录，只有成功、不可重试失败或代次取代才收尾；保证 consumed 历史、idle、replay 及手动解归档不制造同代次新候选，父链环/缺失/跨 Location 与协调器/agent 不可解析均失败关闭，事件异步去重且不重入家族锁，并补前台/后台延期后重启不丢重评且不重复通知、旧代次取代仍先交付结果及手动解归档测试。
- [x] 2.7 实现凭 sessionID 续用、新后代创建和显式 WorkRun 恢复时恢复目标及所需普通子代理祖先的可见性，用唯一 generation 与会话家族短临界区防止旧收尾及祖先归档隐藏新工作/新后代；补权限/parentID 校验先于可见性变更、新旧代次、新建/恢复后代竞态、重启身份识别、逐节点原归档时间补偿、admission/wake 失败补偿、主会话状态不变及历史 replay 不批量归档的聚焦测试，并在 `packages/core` 运行 `bun typecheck`。

## 3. 工具改进整理失败关闭

- [x] 3.1 实现发车前、启动恢复枚举与 organize 锁内模型工作前三层 `failed` 守卫，把失败状态写入留在同一 organize 锁临界区，保持新证据只追加 pending 且不改 failed，增加 `failed-closed` 无操作结果且守卫不得覆盖原失败原因；在 `packages/plugin` 用失败后 recoverOnce、新证据、supplement 及新证据与旧失败收尾竞争测试验证 `startBackground` 调用数不再增长。
- [x] 3.2 为 reorganize 接入宿主在原会话的逐次系统确认，展示指纹与一次后台整理/模型请求含义，不使用可永久保存的权限放行或 AI 自我声明代替；确认前不得改 revision、状态、pending 或队列，拒绝/取消/未装配保持失败现场，确认后仅解锁一次；补 Core 宿主与 plugin 主动入口聚焦测试。
- [x] 3.3 增加缺省为 0 的可选 `organize_revision`，让确认后的 reorganize 原子推进代次且不等待旧 organize 锁，旧成功/失败回写按代次返回 `superseded`；补一次确认仅一次发车、旧成功/失败不得覆盖新解锁、旧尝试等待父会话时仍能复位、未失败 pending 重启恢复、两个实例竞争不重复发车及旧文档兼容测试，运行聚焦 `tool-insight/organizer` 与主动入口测试。
- [x] 3.4 核对成功整理、取消、create 前模型/agent 失败及归档失败的组合路径，验证证据、失败原因、pending 与既有非阻断语义不回归；在 `packages/plugin` 运行相关测试与 `bun typecheck`。

## 4. 跨页工作台端到端回归

- [x] 4.1 构造局部 `/api/session` 多页 HTTP 夹具，使用至少 1001 条未归档轻量元数据及不参与结果的归档记录、两个分居首页/后续页的绑定主会话及后续页未完成 WorkRun；验证每页归档过滤正确、切换器完整列出归属项、未绑定后代仍嵌套且按书记忆恢复到后续页会话。
- [x] 4.2 构造首页成功而第二页失败或游标重复的回归，验证原按书记忆保留、不改跳首页候选、不进入懒创建、不显示部分成功列表，并提供既有失败重试入口。
- [x] 4.3 运行新增 Playwright 用例及受影响的既有会话切换器/子代理/批注/审批/导入/记忆/设定收件箱 e2e 与 `bun typecheck:e2e`，验证完成子代理从未归档树移除、当前打开路由仍可读、活动后代与未完成 WorkRun 不被隐藏、续用/恢复后祖先链重新可见，并确认 1001 条夹具不创建 provider turn、消息时间线或大规模可见 DOM。
- [x] 4.4 修复真实 HTTP 验收发现的 cursor 页大小断裂：cursor 固化可选 limit，Server 续页优先使用显式 limit、其次 cursor limit、最后默认 50；以 122 个根会话验证首页 60、续页仅 cursor 仍返回 60 并连续读完，兼容旧 cursor，重新生成 Client 并复跑 App 跨页与真实数据验收。

## 5. 真实数据验收与收尾验证

- [x] 5.1 验收真实 `D:/AI/Novels/projects/adult` 目录中的《堕落系统》和《堕落天使之不归路》，验收前重新只读记录主会话位置、WorkRun 单元数与状态，确认原主会话与后续页子代理恢复可见、未完成单元仍可读且 paused 状态不被自动修改；若现场未变则核对既有 91 单元基线，记录不依赖手工解归档或改绑定的验收证据。
- [x] 5.2 使用持续失败的工具改进问题夹具验收失败关闭，连续两次恢复与追加新证据均不新增归因 Session/模型请求，未确认 reorganize 不解锁，系统确认后仅新增一次；确认新建内部会话与新完成普通子代理均终态归档、后续分页不再扫描这些归档记录、续用子代理及普通祖先自动解除归档，而主会话和历史会话未被批量改写。
- [x] 5.3 等待人工冒烟通过后运行全量回归：仓库根 `bun turbo typecheck`，`packages/app`、`packages/core`、`packages/plugin`、`packages/client`、`packages/opennovel` 各自全量测试，以及变更文件 oxlint；任一失败先归因并修复后重跑。
- [x] 5.4 运行 `packages/opennovel` 的 `bun run script/httpapi-exercise.ts --mode coverage`（至少 coverage 模式）与 `packages/client` 的 `bun run check:generated`，确认 roots/archived 行为变化、生成物一致性及既有 HttpApi 覆盖无回归。
- [x] 5.5 检查 `bookSessionListParams` 无残留、无重复分页/归档实现、无人引用的新导出、只服务死代码的 import 或未消费查询通道，并确认主会话未接入自动归档、普通 cutter/cleaner 仅在明确作业终态归档；运行 `openspec validate bound-session-integrity --strict`，检查提交 trailer 与最终干净工作树。

## Workflow follow-up

- 实现提交全部记录到 `Implementation Commits` 后，同步六份书籍流程规格、会话列表查询规格、工具改进规格与子代理可见性规格，再执行归档。
- 推送功能性代码后确认 generate / typecheck / test 全部通过，再按仓库流程合并与清理分支。
- 另行评估普通写作子代理的长期存储配额、历史内部会话清理与专用绑定家族查询，不把这些工作伪装成本变更已完成。

## Implementation Commits

- `88c9ad9f88` docs(openspec): 建立 bound-session-integrity 提案
- `01d1254c83` docs(openspec): 完善 bound-session-integrity 子会话归档
- `e4c56b8bf5` docs(openspec): 审查 bound-session-integrity 归档边界
- `b983a98799` docs(openspec): 穷尽审查 bound-session-integrity 提案
- `2ab8b8dd0e` fix(core): 补齐会话列表根节点与归档过滤
- `4f3df7e200` feat(protocol): 增加会话归档状态查询过滤
- `fc25d4cba7` test(opennovel): 覆盖会话过滤与游标契约
- `9056c49adc` docs(openspec): 记录会话查询契约实施进度
- `4f17dfec49` fix(app): 完整读取书内绑定会话分页
- `913022a9a9` docs(openspec): 记录书内完整分页实施进度
- `95dbde430f` fix(app): 守住书内会话定位失败边界
- `fcaca55d36` docs(openspec): 记录会话调用方防误发进度
- `3bee12c617` fix(app): 保持归档子会话当前阅读连续性
- `d24289e570` docs(openspec): 记录归档会话阅读适配进度
- `2f3feb9550` feat(core): 归档终态内部后台会话
- `a4e31f1399` docs(openspec): 记录内部会话终态归档进度
- `d4b19d1b58` feat(core): 完善子代理终态归档与续用恢复
- `a3cd593ca8` docs(openspec): 记录子代理归档恢复进度
- `0266397eb4` fix(plugin): 失败关闭工具整理并隔离旧代次
- `9c8a3621d4` feat(core): 增加逐次重新整理系统确认
- `1cc6e7c545` docs(openspec): 记录整理失败关闭实施进度
- `f71665d8c5` test(app): 覆盖跨页会话完整性与归档续用
- `f3e3571f41` docs(openspec): 记录跨页工作台回归进度
- `daaa69131f` fix(server): 固化会话游标页大小
- `53b073ba35` docs(openspec): 记录游标与真实书籍验收
- `00fe2bce6d` docs(openspec): 记录失败关闭与归档验收
- `dfeee89365` docs(openspec): 记录全量回归与收尾审计

### 归档后收尾修复

- `53e11c87ca` chore(sdk): 同步会话归档查询契约——补跑仓库根 generate，同步 archived 查询参数并修复 CI generate 差异。
- `e6fb5ba503` test(opennovel): 修正游标过滤夹具编码——roots/archived 改用线格式字符串，修复 effect 模式 InvalidCursorError。

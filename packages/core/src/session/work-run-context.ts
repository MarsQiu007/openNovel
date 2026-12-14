export * as WorkRunContext from "./work-run-context"

import { Effect, Schema } from "effect"
import { NonNegativeInt, optional } from "@opennovel-ai/schema/schema"
import { ItemStatus, Run } from "@opennovel-ai/schema/session-work-run"
import { SystemContext } from "../system-context/index"

// 新增定位字段全部 optional：既有 SessionContextEpoch 快照无需 statuses 以外的字段即可解码，
// 升级后首次 reconcile 以新摘要格式更新一次，不因 codec 变更触发全量 baseline 重建
const Value = Schema.Struct({
  goal: Schema.String,
  progressNote: Schema.String,
  statuses: Schema.Array(ItemStatus),
  activeSeq: optional(NonNegativeInt),
  nextSeq: optional(NonNegativeInt),
  blockedSeqs: optional(Schema.Array(NonNegativeInt)),
  blockedCount: optional(NonNegativeInt),
})
type Value = typeof Value.Type

const key = SystemContext.Key.make("session/work-run")
const BLOCKED_SUMMARY_LIMIT = 20

const statusSummary = (statuses: ReadonlyArray<ItemStatus>) => {
  if (statuses.length === 0) return "（无单元）"
  const count = (target: ItemStatus) => statuses.filter((status) => status === target).length
  return `完成 ${count("done")} / 进行中 ${count("in_progress")} / 待处理 ${count("pending")} / 受阻 ${count("blocked")} / 跳过 ${count("skipped")}`
}

const positionSummary = (current: Value) => {
  const parts = [
    ...(current.activeSeq === undefined ? [] : [`进行中 #${current.activeSeq}`]),
    ...(current.nextSeq === undefined ? [] : [`下一待处理 #${current.nextSeq}`]),
  ]
  if (current.blockedSeqs !== undefined && current.blockedSeqs.length > 0) {
    const shown = current.blockedSeqs
      .slice(0, BLOCKED_SUMMARY_LIMIT)
      .map((seq) => `#${seq}`)
      .join(", ")
    const total = current.blockedCount ?? current.blockedSeqs.length
    parts.push(`受阻 ${shown}${total > BLOCKED_SUMMARY_LIMIT ? ` 等 ${total} 个` : ""}`)
  }
  return parts.length === 0 ? "" : `；${parts.join("；")}`
}

// runner 每回合按会话 active WorkRun 动态组合本源，无 active 队列时组合 SystemContext.empty
// ——快照无 key 即不注入、不发事件，普通无队列会话零开销。队列创建当回合 reconcile 把
// baseline 渲染为更新注入；挂起/恢复/终结时 work-run 服务同步 SessionContextEpoch.reset
// 失效（design D4），下回合 initialize 以新状态重新生成 baseline——removed 文案仅在
// reset 缺席的间隙由 reconcile 兜底渲染解除通知
export const forRun = (run: Run): SystemContext => {
  const active = run.items.find((item) => item.status === "in_progress")
  const next = run.items.find((item) => item.status === "pending")
  const blocked = run.items.filter((item) => item.status === "blocked")
  const value: Value = {
    goal: run.goal,
    progressNote: run.progressNote,
    statuses: run.items.map((item) => item.status),
    ...(active === undefined ? {} : { activeSeq: active.seq }),
    ...(next === undefined ? {} : { nextSeq: next.seq }),
    ...(blocked.length === 0
      ? {}
      : {
          blockedSeqs: blocked.slice(0, BLOCKED_SUMMARY_LIMIT).map((item) => item.seq),
          blockedCount: blocked.length,
        }),
  }
  return SystemContext.make({
    key,
    codec: Value,
    load: Effect.succeed(value),
    baseline: (current) =>
      [
        `【工作队列进行中】目标：${current.goal}；单元状态：${statusSummary(current.statuses)}${positionSummary(current)}`,
        "- 禁止以纯文本结束回合：队列仍有待处理或进行中的单元时，必须继续调用 workrun 工具领取下一单元推进工作，直到队列完结或被挂起。",
        "- 每回合经 workrun progress 更新进度笔记，使最新进展常驻上下文近端；步数到限的强制总结回合禁用工具、无法临时写进度，常态化复述是进度的持久保障。",
        "- 上下文自动压缩与回合步数到限属系统正常续跑机制，队列、进度笔记与游标均已持久化；MUST NOT 以上下文、token 或步数接近上限为由调用 workrun pause 或停机等待用户（仅确需用户在互斥方案间决策或存在不可绕开的外部阻塞时才可 pause）。",
        "- 若剩余单元因同一不可绕开的外部阻塞（如必需工具缺失）均无法推进，应直接调用 workrun(action=\"pause\") 挂起队列并说明原因，禁止将剩余单元批量标为受阻后以 finish 终结队列。",
      ].join("\n"),
    update: (_previous, current) =>
      `【工作队列进度已更新】目标：${current.goal}；单元状态：${statusSummary(current.statuses)}${positionSummary(current)}；最新进度笔记：${current.progressNote}`,
    removed: () =>
      "【工作队列已停止】活动工作队列已挂起或全部终结，自动续跑约束解除；恢复队列后会重新注入约束。",
  })
}

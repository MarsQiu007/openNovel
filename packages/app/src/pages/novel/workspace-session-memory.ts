import {
  findNovelSessionNode,
  settleRememberedSession,
  type NovelSessionOption,
} from "@/context/novel-queries"

/** 完整树刷新后结算记忆；当前路由归档后重新入树时，即使旧记忆已清也恢复指向。 */
export function settleWorkspaceSessionMemory(input: {
  rememberedSessionID: string | undefined
  currentSessionID: string | undefined
  sessions: readonly NovelSessionOption[]
  fetching: boolean
}) {
  const settled = settleRememberedSession(input)
  if (input.fetching || !input.currentSessionID) return settled
  return findNovelSessionNode(input.sessions, input.currentSessionID) ? input.currentSessionID : settled
}

/**
 * 会话归属继承解析（V2 版，subagent-session-binding D2）：以 ctx.session.get
 * 逐级读取 parentID 作为父链访问器，交由 novel-store 按「自身绑定 → 单书懒绑定 →
 * 最近绑定祖先 → 无归属」解析并幂等写回继承。父链查询失败由解析层按无归属降级，
 * 不阻断调用方流程。
 */
import type { SessionDomain } from "../../v2/effect/session.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { type Db, resolveNovelForSessionWithInheritance } from "../session-store.js"
import { resolveNovelId } from "./shared.js"

export function resolveSessionNovel(
  session: SessionDomain,
  sessionId: string,
  directory: string | null | undefined,
): Promise<string | undefined> {
  return resolveNovelForSessionWithInheritance(sessionId, directory, async (id) => {
    const ref = await session.get(id).catch(() => undefined)
    return ref?.parentID
  })
}

/**
 * 工具层统一小说归属解析：显式 novel_id 优先，其次会话绑定（含父链继承）与单书兜底；
 * 仍无法唯一解析时返回参数错误，指引传参、绑定书籍或初始化。
 */
export async function requireToolNovelId(
  session: SessionDomain,
  db: Db,
  sessionId: string,
  directory: string | null | undefined,
  explicitNovelId?: string,
): Promise<string> {
  const explicit = explicitNovelId?.trim() ?? ""
  const novelId =
    explicit.length > 0
      ? await resolveNovelId(db, explicit)
      : await resolveSessionNovel(session, sessionId, directory)
  if (novelId) return novelId
  throw toolFailure(
    "param_error",
    "无法唯一解析小说归属：当前会话未绑定书籍，且库内不存在唯一可回落的小说。请提供 novel_id 或先绑定书籍；可先用 list_novels 查看现有小说，库内还没有小说时请先初始化。",
  )
}

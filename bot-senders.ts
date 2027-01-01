// Agent-to-agent support: let *other bots* reach this channel, per-channel and
// per-bot-id, with a deterministic cap on how many bot-originated turns can be
// delivered in a window.
//
// Upstream drops every bot message (`if (msg.author.bot) return`). That is the
// right default: without it, two bots that answer each other loop forever and
// burn tokens on both sides. But it also makes agent-to-agent coordination
// impossible, so we open it behind two locks:
//
//   1. allowBots — an explicit list of bot user IDs, per channel. Absent or
//      empty means upstream behavior (drop). Our own id never passes.
//   2. a turn limiter — even with the allowlist, a channel only delivers
//      botTurnLimit bot messages per botTurnWindowMs. Past that they are
//      dropped until the window slides. requireMention already means an agent
//      only wakes when addressed; this is the backstop for when two models
//      decide to keep addressing each other.

export const BOT_TURN_LIMIT_DEFAULT = 12
export const BOT_TURN_WINDOW_MS_DEFAULT = 10 * 60_000

export type BotSenderPolicy = {
  /** Bot user IDs allowed to speak in this channel. Absent/empty = drop all bots. */
  allowBots?: string[]
  /** Max bot-originated messages delivered per window. Default 12. 0 = block. */
  botTurnLimit?: number
  /** Sliding window in ms. Default 600000 (10 min). */
  botTurnWindowMs?: number
}

/** Is this bot sender on the channel's allowlist? Our own id never is. */
export function botSenderAllowed(
  senderId: string,
  selfId: string | undefined,
  policy: BotSenderPolicy | undefined,
): boolean {
  if (!policy) return false
  if (selfId && senderId === selfId) return false
  return (policy.allowBots ?? []).includes(senderId)
}

export type BotTurnLimiter = {
  /** Record a bot turn for this channel. false = over the cap, drop it. */
  take(channelId: string, policy: BotSenderPolicy | undefined, now?: number): boolean
  /** Bot turns currently inside the window. Testing/diagnostics. */
  size(channelId: string, policy: BotSenderPolicy | undefined, now?: number): number
}

export function createBotTurnLimiter(): BotTurnLimiter {
  const hits = new Map<string, number[]>()

  const prune = (channelId: string, windowMs: number, now: number): number[] => {
    const kept = (hits.get(channelId) ?? []).filter(t => now - t < windowMs)
    if (kept.length > 0) hits.set(channelId, kept)
    else hits.delete(channelId)
    return kept
  }

  const limits = (policy: BotSenderPolicy | undefined) => ({
    limit: policy?.botTurnLimit ?? BOT_TURN_LIMIT_DEFAULT,
    windowMs: policy?.botTurnWindowMs ?? BOT_TURN_WINDOW_MS_DEFAULT,
  })

  return {
    take(channelId, policy, now = Date.now()) {
      const { limit, windowMs } = limits(policy)
      const kept = prune(channelId, windowMs, now)
      if (kept.length >= limit) return false
      kept.push(now)
      hits.set(channelId, kept)
      return true
    },
    size(channelId, policy, now = Date.now()) {
      const { windowMs } = limits(policy)
      return prune(channelId, windowMs, now).length
    },
  }
}

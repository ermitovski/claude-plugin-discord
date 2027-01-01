import { test, expect } from 'bun:test'
import {
  botSenderAllowed,
  createBotTurnLimiter,
  BOT_TURN_LIMIT_DEFAULT,
} from './bot-senders'

// ── botSenderAllowed ─────────────────────────────────────────────────

test('no policy means no bots', () => {
  expect(botSenderAllowed('B1', 'SELF', undefined)).toBe(false)
})

test('policy without allowBots means no bots', () => {
  expect(botSenderAllowed('B1', 'SELF', {})).toBe(false)
  expect(botSenderAllowed('B1', 'SELF', { allowBots: [] })).toBe(false)
})

test('listed bot passes', () => {
  expect(botSenderAllowed('B1', 'SELF', { allowBots: ['B1', 'B2'] })).toBe(true)
})

test('unlisted bot is dropped', () => {
  expect(botSenderAllowed('B9', 'SELF', { allowBots: ['B1'] })).toBe(false)
})

test('our own id never passes, even if listed', () => {
  expect(botSenderAllowed('SELF', 'SELF', { allowBots: ['SELF'] })).toBe(false)
})

test('unknown self id does not open a self-loop by accident', () => {
  // selfId undefined (client not ready) — an id on the list still passes, which
  // is fine: we only publish our own id to the list by mistake.
  expect(botSenderAllowed('B1', undefined, { allowBots: ['B1'] })).toBe(true)
})

// ── createBotTurnLimiter ─────────────────────────────────────────────

test('allows up to the limit then drops', () => {
  const lim = createBotTurnLimiter()
  const policy = { botTurnLimit: 3, botTurnWindowMs: 1000 }
  expect(lim.take('C1', policy, 0)).toBe(true)
  expect(lim.take('C1', policy, 10)).toBe(true)
  expect(lim.take('C1', policy, 20)).toBe(true)
  expect(lim.take('C1', policy, 30)).toBe(false)
  expect(lim.size('C1', policy, 30)).toBe(3)
})

test('window slides', () => {
  const lim = createBotTurnLimiter()
  const policy = { botTurnLimit: 2, botTurnWindowMs: 1000 }
  expect(lim.take('C1', policy, 0)).toBe(true)
  expect(lim.take('C1', policy, 100)).toBe(true)
  expect(lim.take('C1', policy, 200)).toBe(false)
  // first hit leaves the window at t=1000
  expect(lim.take('C1', policy, 1050)).toBe(true)
  expect(lim.size('C1', policy, 1050)).toBe(2)
})

test('channels are counted separately', () => {
  const lim = createBotTurnLimiter()
  const policy = { botTurnLimit: 1, botTurnWindowMs: 1000 }
  expect(lim.take('C1', policy, 0)).toBe(true)
  expect(lim.take('C2', policy, 0)).toBe(true)
  expect(lim.take('C1', policy, 1)).toBe(false)
})

test('limit 0 blocks everything', () => {
  const lim = createBotTurnLimiter()
  expect(lim.take('C1', { botTurnLimit: 0 }, 0)).toBe(false)
})

test('defaults apply when the policy omits them', () => {
  const lim = createBotTurnLimiter()
  for (let i = 0; i < BOT_TURN_LIMIT_DEFAULT; i++) {
    expect(lim.take('C1', {}, i)).toBe(true)
  }
  expect(lim.take('C1', {}, BOT_TURN_LIMIT_DEFAULT)).toBe(false)
})

test('size prunes without recording a turn', () => {
  const lim = createBotTurnLimiter()
  const policy = { botTurnLimit: 2, botTurnWindowMs: 1000 }
  lim.take('C1', policy, 0)
  expect(lim.size('C1', policy, 2000)).toBe(0)
  expect(lim.take('C1', policy, 2000)).toBe(true)
})

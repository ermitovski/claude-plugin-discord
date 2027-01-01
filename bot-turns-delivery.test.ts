import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Runs the real server.ts with a stubbed gateway login (no network, no real
// token) and looks at what reaches Claude on stdout. The limiter has its own
// unit tests; what matters here is the order: mention gate first, turn after.

const CHANNEL = 'C1'
const XAVI = 'U1'
const PEER = 'B1'

type Inbound = { id: string; from: string; bot?: boolean; mention?: boolean; thread?: boolean }

async function deliver(msgs: Inbound[], botTurnLimit: number): Promise<{ ids: string[]; stderr: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'discord-turns-'))
  try {
    writeFileSync(join(dir, 'access.json'), JSON.stringify({
      dmPolicy: 'allowlist', allowFrom: [XAVI], pending: {},
      groups: { [CHANNEL]: { requireMention: true, allowFrom: [], allowBots: [PEER], botTurnLimit } },
    }))
    const preload = join(dir, 'preload.ts')
    writeFileSync(preload, `
      import { Client } from ${JSON.stringify(Bun.resolveSync('discord.js', import.meta.dir))}
      Client.prototype.login = async function () {
        this.user = { id: 'SELF' }
        for (const m of ${JSON.stringify(msgs)}) {
          this.emit('messageCreate', {
            id: m.id, type: 0, content: m.id, reference: null, attachments: new Map(),
            createdAt: new Date(0), channelId: m.thread ? 'T1' : ${JSON.stringify(CHANNEL)},
            author: { id: m.from, username: m.from, bot: !!m.bot },
            mentions: { has: () => !!m.mention },
            channel: {
              id: m.thread ? 'T1' : ${JSON.stringify(CHANNEL)}, type: m.thread ? 11 : 0,
              parentId: m.thread ? ${JSON.stringify(CHANNEL)} : null,
              isThread: () => !!m.thread, sendTyping: async () => {},
            },
          })
          await Bun.sleep(5)
        }
        await Bun.sleep(50)
        process.exit(0)
      }
    `)
    const proc = Bun.spawn([process.execPath, '--preload', preload, 'server.ts'], {
      cwd: import.meta.dir, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', HOME: dir, DISCORD_STATE_DIR: dir, DISCORD_BOT_TOKEN: 'test' },
    })
    const [out, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    const ids = out.split('\n').filter(Boolean).map(l => JSON.parse(l))
      .filter(m => m.method === 'notifications/claude/channel')
      .map(m => m.params.meta.message_id as string)
    return { ids, stderr }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const chatter = (n: number, thread = false): Inbound[] =>
  Array.from({ length: n }, (_, i) => ({ id: `chat${i}`, from: PEER, bot: true, thread }))

test('unmentioned bot messages do not use up the cap', async () => {
  const r = await deliver([...chatter(5), { id: 'ping', from: PEER, bot: true, mention: true }], 2)
  expect(r.ids).toEqual(['ping'])
  expect(r.stderr).not.toContain('bot-turn cap reached')
})

test('nor do unmentioned ones in a thread of the channel', async () => {
  const r = await deliver([...chatter(5, true), { id: 'ping', from: PEER, bot: true, mention: true }], 2)
  expect(r.ids).toEqual(['ping'])
})

test('mentions still hit the cap, and a human is never counted', async () => {
  const pings = [1, 2, 3, 4].map(i => ({ id: `ping${i}`, from: PEER, bot: true, mention: true, thread: i % 2 === 0 }))
  const r = await deliver([...pings, { id: 'human', from: XAVI, mention: true }], 2)
  expect(r.ids).toEqual(['ping1', 'ping2', 'human'])
  expect(r.stderr).toContain('bot-turn cap reached on C1, dropping B1')
})

test('a bot outside allowBots is dropped even when it mentions us', async () => {
  const r = await deliver([{ id: 'spam', from: 'B9', bot: true, mention: true }], 2)
  expect(r.ids).toEqual([])
})

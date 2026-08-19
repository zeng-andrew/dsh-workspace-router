import { describe, expect, it } from 'vitest'
import apply from '../src/host/index.js'

// ── minimal fake DSH host ──

interface FakeSession {
  meta?: { agentPreset?: string }
  events: Array<{ type: string; data: { message: { content: Array<{ type: string; text: string }> } } }>
}

interface FakeWorkspace {
  id: string
  path: string
  title: string
  sessionIds: string[]
  createdAt: string
  updatedAt: string
}

class FakeWorkspaceRegistry {
  private readonly map = new Map<string, FakeWorkspace>()
  private seq = 1
  constructor(workspaces: FakeWorkspace[] = []) {
    for (const ws of workspaces) this.map.set(ws.id, ws)
  }
  list(): FakeWorkspace[] {
    return [...this.map.values()]
  }
  get(id: string): FakeWorkspace | undefined {
    return this.map.get(id)
  }
  async create(path: string, title?: string): Promise<FakeWorkspace> {
    const existing = [...this.map.values()].find((w) => w.path === path)
    if (existing) return existing
    const ws: FakeWorkspace = {
      id: `ws_${this.seq++}`,
      path,
      title: title ?? path.split(/[\\/]/).pop()!,
      sessionIds: [],
      createdAt: '',
      updatedAt: '',
    }
    this.map.set(ws.id, ws)
    return ws
  }
  async delete(id: string): Promise<boolean> {
    return this.map.delete(id)
  }
}

function userEvent(text: string): FakeSession['events'][number] {
  return { type: 'user/message', data: { message: { content: [{ type: 'text', text }] } } }
}

function assistantEvent(text: string): FakeSession['events'][number] {
  return { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } }
}

interface FakeHost {
  ctx: any
  provided: Record<string, unknown>
  tools: Array<{ name: string }>
  registry: FakeWorkspaceRegistry
}

function makeHost(workspaces: FakeWorkspace[] = [], sessions: Map<string, FakeSession> = new Map()): FakeHost {
  const provided: Record<string, unknown> = {}
  const tools: Array<{ name: string }> = []
  const registry = new FakeWorkspaceRegistry(workspaces)
  const ctx: any = {
    logger: () => ({ warn: () => {}, info: () => {} }),
    effect: (fn: () => unknown) => { fn() },
    provide: (name: string, value: unknown) => { provided[name] = value },
    get: () => undefined,
    tools: { register: (tool: { name: string }) => { tools.push(tool) } },
    storage: { backend: { names: () => [], get: () => null } },
    workspaceRegistry: registry,
    sessionPersistence: { inspect: async (id: string) => sessions.get(id) },
  }
  return { ctx, provided, tools, registry }
}

/** Flushes pending microtasks (all fakes resolve synchronously-async). */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

async function boot(host: FakeHost): Promise<any> {
  apply(host.ctx, {})
  const system = host.provided.workspaceRouter as any
  await system.refresh()
  await flush()
  return system
}

function ws(id: string, path: string, title: string, sessionIds: string[] = []): FakeWorkspace {
  return { id, path, title, sessionIds, createdAt: '', updatedAt: '' }
}

// ── tests ──

describe('workspace auto-adoption (host)', () => {
  it('auto-adopts existing workspaces without project_register', async () => {
    const host = makeHost([
      ws('ws_article', 'F:\\article', 'Article'),
      ws('ws_image', 'F:\\image', 'Image'),
    ])
    const system = await boot(host)

    const projects = system.listProjects()
    expect(projects.map((p: any) => p.id).sort()).toEqual(['article', 'image'])
    for (const p of projects) {
      expect(p.status).toBe('active')
      expect(p.workspaceId).toBeTruthy()
      expect(p.workspacePath).toBeTruthy()
      expect(p.adoptedAt).toBeTruthy()
    }
  })

  it('adopts a workspace created after startup on the next route', async () => {
    const host = makeHost([])
    const system = await boot(host)
    expect(system.listProjects()).toHaveLength(0)

    await host.registry.create('F:\\new-executor', 'new-executor')
    await system.route('随便什么消息')
    const ids = system.listProjects().map((p: any) => p.id)
    expect(ids).toContain('new-executor')
  })

  it('routes by auto-adopted id and falls back to assistant', async () => {
    const host = makeHost([ws('ws_article', 'F:\\article', 'Article')])
    const system = await boot(host)

    const hit = await system.route('帮我处理 article 的写作')
    expect(hit).toMatchObject({ projectId: 'article', method: 'alias' })

    const miss = await system.route('帮我研究一下家庭 NAS 怎么搭')
    expect(miss).toMatchObject({ projectId: null, method: 'assistant' })
  })

  it('keeps focus continuity and re-routes only on an explicit cross-domain switch', async () => {
    const host = makeHost([
      ws('ws_article', 'F:\\article', 'Article'),
      ws('ws_image', 'F:\\image', 'Image'),
    ])
    const system = await boot(host)

    const first = await system.resolveConversation('wechat', 'u1', 'image 处理封面')
    expect(first?.projectId).toBe('image')

    // continuity: next message stays in the same session
    const second = await system.resolveConversation('wechat', 'u1', '继续刚才的工作')
    expect(second?.projectId).toBe('image')
    expect(second?.sessionId).toBe(first?.sessionId)

    // 明确跨领域: user explicitly names another workspace id -> re-route
    const switched = await system.resolveConversation('wechat', 'u1', 'article 写作任务')
    expect(switched?.projectId).toBe('article')
    expect(switched?.sessionId).not.toBe(first?.sessionId)
    expect(system.getFocus('wechat:u1')?.projectId).toBe('article')
  })

  it('excludes archived profiles from routing and restores them', async () => {
    const host = makeHost([ws('ws_article', 'F:\\article', 'Article')])
    const system = await boot(host)

    expect((await system.route('article 任务')).projectId).toBe('article')
    expect(await system.archiveProject('article')).toBe(true)

    expect(await system.route('article 任务')).toMatchObject({ projectId: null, method: 'assistant' })
    expect(system.listProjects()[0].status).toBe('archived')

    expect(await system.restoreProject('article')).toBe(true)
    expect((await system.route('article 任务')).projectId).toBe('article')
  })

  it('marks profiles inactive when the workspace disappears', async () => {
    const host = makeHost([
      ws('ws_article', 'F:\\article', 'Article'),
      ws('ws_image', 'F:\\image', 'Image'),
    ])
    const system = await boot(host)

    await host.registry.delete('ws_image')
    await system.route('任意消息')

    const image = system.listProjects().find((p: any) => p.id === 'image')
    expect(image.status).toBe('inactive')
    expect((await system.route('image 相关任务')).projectId).toBeNull()
  })

  it('tombstones removed profiles instead of re-adopting; registerProject re-tracks', async () => {
    const host = makeHost([ws('ws_image', 'F:\\image', 'Image')])
    const system = await boot(host)
    expect(system.listProjects()).toHaveLength(1)

    expect(await system.removeProject('image', false)).toBe(true)
    // workspace still registered — must NOT be re-adopted by a sync
    await system.route('任意消息')
    expect(system.listProjects().some((p: any) => p.id === 'image')).toBe(false)

    // explicit register re-tracks it
    await system.registerProject({ id: 'image', workspaceId: 'ws_image' })
    expect(system.listProjects().some((p: any) => p.id === 'image')).toBe(true)
  })

  it('builds bootstrap fingerprint and preset from existing session history', async () => {
    const sessions = new Map<string, FakeSession>([
      ['s1', {
        meta: { agentPreset: 'codex' },
        events: [userEvent('实现 Codex 执行器'), assistantEvent('完成 executor 设计')],
      }],
    ])
    const host = makeHost(
      [ws('ws_executor', 'F:\\dsh-agent-executor', 'dsh-agent-executor', ['s1'])],
      sessions,
    )
    const system = await boot(host)
    await flush() // let the async bootstrap extraction settle

    const profile = system.listProjects().find((p: any) => p.id === 'dsh-agent-executor')
    expect(profile.bootstrapTerms.length).toBeGreaterThan(0)
    expect(profile.bootstrapTerms.join(' ')).toMatch(/codex|executor|执行/)
    expect(profile.presetId).toBe('codex')

    // cold-start routing works from the bootstrap fingerprint alone
    const decision = await system.route('Codex 执行器 出问题了')
    expect(decision.projectId).toBe('dsh-agent-executor')
    expect(decision.method).toBe('fingerprint')
  })

  it('registers the management tools', async () => {
    const host = makeHost([])
    await boot(host)
    const names = host.tools.map((t) => t.name)
    for (const expected of [
      'project_register',
      'project_remove',
      'project_list',
      'project_update',
      'project_archive',
      'project_restore',
      'project_route',
      'project_open',
      'project_release',
      'project_focus',
      'project_suggest',
      'project_invoke',
      'task_record',
      'task_list',
      'task_query',
      'artifact_publish',
      'artifact_resolve',
    ]) {
      expect(names).toContain(expected)
    }
  })
})

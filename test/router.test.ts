import { describe, expect, it } from 'vitest'
import { MemoryProjectStore } from '../src/storage/memory-store.js'
import { ProjectRouter } from '../src/routing/router.js'
import { ProjectRegistry } from '../src/project/registry.js'
import { TaskIndex } from '../src/task/task-index.js'
import type { ProjectProfile } from '../src/types.js'

const article: ProjectProfile = {
  id: 'article',
  workspaceId: 'ws_article',
  presetId: 'article',
  aliases: ['推文', '公众号', '写文章'],
  routingSeed: ['写作', '标题', '新闻', '排版'],
}

const loom: ProjectProfile = {
  id: 'loom',
  workspaceId: 'ws_loom',
  presetId: 'loom',
  aliases: ['LOOM', '测试框架'],
  routingSeed: ['串口', 'GPIB', '自动化测试', 'PyVISA', 'coverage'],
}

describe('ProjectRouter', () => {
  it('routes by explicit alias', async () => {
    const store = new MemoryProjectStore()
    await new ProjectRegistry(store).register(loom)
    await new ProjectRegistry(store).register(article)

    const router = new ProjectRouter(store)
    const decision = await router.route('看看 LOOM 那个 GPIB 卡死问题')
    expect(decision.method).toBe('alias')
    expect(decision.projectId).toBe('loom')
  })

  it('routes by fingerprint when there is no explicit alias', async () => {
    const store = new MemoryProjectStore()
    await new ProjectRegistry(store).register(article)
    await new ProjectRegistry(store).register(loom)

    const router = new ProjectRouter(store)
    const decision = await router.route('看看 GPIB 卡死问题')
    expect(decision.method).toBe('fingerprint')
    expect(decision.projectId).toBe('loom')
  })

  it('falls back to assistant when nothing matches', async () => {
    const store = new MemoryProjectStore()
    await new ProjectRegistry(store).register(article)

    const router = new ProjectRouter(store)
    const decision = await router.route('帮我研究一下家庭 NAS 怎么搭')
    expect(decision.method).toBe('assistant')
    expect(decision.projectId).toBeNull()
  })

  it('improves routing from task history', async () => {
    const store = new MemoryProjectStore()
    await new ProjectRegistry(store).register({
      id: 'loom',
      workspaceId: 'ws_loom',
      presetId: 'loom',
      aliases: [],
      routingSeed: [],
    })
    await new ProjectRegistry(store).register({
      id: 'article',
      workspaceId: 'ws_article',
      presetId: 'article',
      aliases: [],
      routingSeed: ['写作'],
    })

    const tasks = new TaskIndex(store)
    await tasks.record({
      projectId: 'loom',
      request: 'GPIB 卡死问题排查',
      summary: '修复 GPIB 通信超时',
    })

    const router = new ProjectRouter(store)
    const decision = await router.route('GPIB 通信超时怎么处理')
    expect(decision.projectId).toBe('loom')
    expect(decision.method).toBe('fingerprint')
  })

  it('cold-starts routing from bootstrap terms when there is no task history', async () => {
    const store = new MemoryProjectStore()
    await new ProjectRegistry(store).register({
      id: 'executor',
      workspaceId: 'ws_executor',
      presetId: 'standard',
      aliases: [],
      routingSeed: [],
      title: 'dsh-agent-executor',
      workspacePath: 'F:\\dsh-agent-executor',
      bootstrapTerms: ['codex', 'executor', '执行器'],
    })

    const router = new ProjectRouter(store)
    const decision = await router.route('帮我看看 Codex 执行器的问题')
    expect(decision.projectId).toBe('executor')
    expect(decision.method).toBe('fingerprint')
  })

  it('never routes to archived profiles (alias and fingerprint)', async () => {
    const store = new MemoryProjectStore()
    await new ProjectRegistry(store).register({
      id: 'loom',
      workspaceId: 'ws_loom',
      presetId: 'loom',
      aliases: ['LOOM'],
      routingSeed: ['GPIB'],
      status: 'archived',
    })
    await new ProjectRegistry(store).register(article)

    const router = new ProjectRouter(store)
    // explicit alias to the archived project must NOT match
    expect(await router.route('看看 LOOM 的问题')).toMatchObject({ projectId: null, method: 'assistant' })
    // fingerprint must not match it either
    const decision = await router.route('GPIB 卡死问题')
    expect(decision.projectId).not.toBe('loom')
  })

  it('never routes to inactive profiles', async () => {
    const store = new MemoryProjectStore()
    await new ProjectRegistry(store).register({
      id: 'gone',
      workspaceId: 'ws_gone',
      presetId: 'standard',
      aliases: ['GONE'],
      routingSeed: [],
      status: 'inactive',
    })

    const router = new ProjectRouter(store)
    expect(await router.route('GONE 相关任务')).toMatchObject({ projectId: null, method: 'assistant' })
  })

  it('restores archived profiles back into routing', async () => {
    const store = new MemoryProjectStore()
    const registry = new ProjectRegistry(store)
    await registry.register({
      id: 'loom',
      workspaceId: 'ws_loom',
      presetId: 'loom',
      aliases: ['LOOM'],
      routingSeed: [],
      status: 'archived',
    })

    const router = new ProjectRouter(store)
    expect((await router.route('LOOM 任务')).projectId).toBeNull()

    await registry.register({
      id: 'loom',
      workspaceId: 'ws_loom',
      presetId: 'loom',
      aliases: ['LOOM'],
      routingSeed: [],
      status: 'active',
    })
    expect((await router.route('LOOM 任务')).projectId).toBe('loom')
  })
})

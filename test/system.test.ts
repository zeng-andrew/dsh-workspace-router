import { describe, expect, it } from 'vitest'
import { ProjectSystem } from '../src/index.js'
import { sequentialId } from '../src/util/ids.js'

describe('ProjectSystem', () => {
  it('opens a project and binds a conversation to its session', async () => {
    const system = new ProjectSystem({ sessionIdGenerator: sequentialId('session', 1) })
    await system.registerProject({
      id: 'article',
      workspaceId: 'ws_article',
      presetId: 'article',
      aliases: ['写文章'],
      routingSeed: ['写作'],
    })
    await system.registerProject({
      id: 'loom',
      workspaceId: 'ws_loom',
      presetId: 'loom',
      aliases: ['LOOM'],
      routingSeed: ['GPIB'],
    })

    const opened = await system.open('article', { conversationKey: 'wechat:user-123' })
    expect(opened).toEqual({ projectId: 'article', sessionId: 'session_1' })

    const focus = await system.focus.get('wechat:user-123')
    expect(focus).toMatchObject({ projectId: 'article', sessionId: 'session_1' })
  })

  it('routes, records a task via focus, and releases', async () => {
    const system = new ProjectSystem({ sessionIdGenerator: sequentialId('session', 1) })
    await system.registerProject({
      id: 'loom',
      workspaceId: 'ws_loom',
      presetId: 'loom',
      aliases: ['LOOM'],
      routingSeed: ['GPIB'],
    })

    const decision = await system.route('看看 GPIB 卡死问题')
    expect(decision.projectId).toBe('loom')

    await system.open('loom', { conversationKey: 'wechat:user-123' })
    const task = await system.recordTask({
      conversationKey: 'wechat:user-123',
      request: 'GPIB 卡死问题排查',
      summary: '修复 GPIB 通信超时',
      artifacts: ['art://loom/t/task_1/log'],
    })
    expect(task.projectId).toBe('loom')
    expect(task.sessionId).toBe('session_1')

    expect(await system.release('wechat:user-123')).toBe(true)
    expect(await system.focus.get('wechat:user-123')).toBeUndefined()
  })

  it('discovers project candidates from assistant tasks', async () => {
    const system = new ProjectSystem()
    await system.recordTask({ projectId: 'assistant', request: '研究家庭 NAS', summary: 'NAS 方案' })
    await system.recordTask({ projectId: 'assistant', request: 'Docker 家庭服务', summary: 'Docker 部署' })
    await system.recordTask({ projectId: 'assistant', request: 'NAS 自动备份', summary: '自动备份' })

    const candidates = await system.suggestProjects({ minTasks: 3, suggestedName: 'homelab' })
    expect(candidates).toHaveLength(1)
    expect(candidates[0].suggestedName).toBe('homelab')
  })

  it('throws when opening an unknown project', async () => {
    const system = new ProjectSystem()
    await expect(system.open('nope')).rejects.toThrow('Unknown project: nope')
  })
})

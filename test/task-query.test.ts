import { describe, expect, it } from 'vitest'
import { MemoryProjectStore } from '../src/storage/memory-store.js'
import { TaskIndex } from '../src/task/task-index.js'
import { TaskQuery } from '../src/task/task-query.js'

describe('TaskQuery', () => {
  it('searches task history by keywords', async () => {
    const store = new MemoryProjectStore()
    const index = new TaskIndex(store)
    await index.record({ projectId: 'loom', request: 'GPIB 卡死问题', summary: '排查 GPIB 通信' })
    await index.record({ projectId: 'article', request: '写一篇推文', summary: '关于 DSH 插件' })

    const query = new TaskQuery(store)
    const results = await query.search('GPIB')
    expect(results).toHaveLength(1)
    expect(results[0].projectId).toBe('loom')
  })

  it('returns recent tasks sorted by createdAt', async () => {
    const store = new MemoryProjectStore()
    const index = new TaskIndex(store)
    await index.record({ projectId: 'a', request: 'x', summary: 'y', createdAt: '2024-01-01T00:00:00.000Z' })
    await index.record({ projectId: 'a', request: 'x', summary: 'y', createdAt: '2024-01-03T00:00:00.000Z' })
    await index.record({ projectId: 'a', request: 'x', summary: 'y', createdAt: '2024-01-02T00:00:00.000Z' })

    const query = new TaskQuery(store)
    const recent = await query.recent('a', 2)
    expect(recent.map((r) => r.createdAt)).toEqual([
      '2024-01-03T00:00:00.000Z',
      '2024-01-02T00:00:00.000Z',
    ])
  })
})

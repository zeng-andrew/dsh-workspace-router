import { describe, expect, it } from 'vitest'
import { MemoryProjectStore } from '../src/storage/memory-store.js'
import { TaskIndex } from '../src/task/task-index.js'
import { sequentialId } from '../src/util/ids.js'

describe('TaskIndex', () => {
  it('records a task with generated metadata', async () => {
    const index = new TaskIndex(
      new MemoryProjectStore(),
      sequentialId('task', 1),
      () => '2024-01-01T00:00:00.000Z',
    )
    const record = await index.record({
      projectId: 'article',
      sessionId: 'session-42',
      request: '写一篇 DSH 插件生态推文',
      summary: '完成公众号技术文章及配套封面',
      artifacts: ['art://article/t/task123/article', 'art://image/t/task456/cover'],
    })

    expect(record.taskId).toBe('task_1')
    expect(record.outcome).toBe('accepted')
    expect(record.createdAt).toBe('2024-01-01T00:00:00.000Z')
    expect(record.artifacts).toHaveLength(2)
  })

  it('lists tasks by project', async () => {
    const store = new MemoryProjectStore()
    const index = new TaskIndex(store, sequentialId('task', 1))
    await index.record({ projectId: 'article', request: 'a', summary: 'b' })
    await index.record({ projectId: 'loom', request: 'c', summary: 'd' })

    expect(await index.list('article')).toHaveLength(1)
    expect(await index.list()).toHaveLength(2)
  })
})

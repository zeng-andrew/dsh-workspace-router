import { describe, expect, it } from 'vitest'
import {
  buildTaskEdges,
  detectCandidates,
  extractSeedTerms,
  suggestCandidate,
} from '../src/formation/project-candidate.js'
import type { TaskRecord } from '../src/types.js'

function task(taskId: string, request: string, summary: string): TaskRecord {
  return {
    taskId,
    projectId: 'assistant',
    sessionId: '',
    request,
    summary,
    outcome: 'accepted',
    artifacts: [],
    createdAt: '2024-01-01T00:00:00.000Z',
  }
}

const nasTasks = [
  task('task_821', '研究一下家庭 NAS 怎么搭', '完成 NAS 方案'),
  task('task_847', 'Docker 家庭服务部署', '部署 Docker 服务'),
  task('task_864', 'NAS 自动备份', '实现自动备份'),
  task('task_901', 'Home Assistant 集成', '集成 Home Assistant'),
]

describe('extractSeedTerms', () => {
  it('counts the number of distinct tasks mentioning each term', () => {
    const stats = extractSeedTerms(nasTasks)
    expect(stats[0]).toBeDefined()
    // "nas" (tasks 821+864) and "家庭" (tasks 821+847) each appear in 2 tasks.
    expect(stats[0].taskCount).toBe(2)
    const byTerm = new Map(stats.map((s) => [s.term, s.taskCount]))
    expect(byTerm.get('nas')).toBe(2)
    expect(byTerm.get('家庭')).toBe(2)
  })
})

describe('buildTaskEdges', () => {
  it('connects tasks sharing a single rare term', () => {
    const edges = buildTaskEdges([
      task('t1', 'GPIB 通信', 'GPIB'),
      task('t2', 'GPIB 卡死', 'GPIB'),
    ])
    expect(edges).toEqual([['t1', 't2']])
  })

  it('connects tasks sharing two common terms', () => {
    const edges = buildTaskEdges([
      task('t1', '部署 服务 网站', '部署 服务'),
      task('t2', '部署 服务 上线', '部署 服务'),
      task('t3', '部署 监控', '部署'),
      task('t4', '部署 日志', '部署'),
    ])
    // t1-t2 share "部署"+"服务" (>= 2) -> edge; others share only "部署".
    expect(edges).toContainEqual(['t1', 't2'])
    expect(edges).not.toContainEqual(['t1', 't3'])
    expect(edges).not.toContainEqual(['t3', 't4'])
  })

  it('does not connect tasks sharing a single common term (no chaining)', () => {
    const edges = buildTaskEdges([
      task('t1', '部署 网站', '部署'),
      task('t2', '部署 上线', '部署'),
      task('t3', '部署 监控', '部署'),
    ])
    expect(edges).toEqual([])
  })
})

describe('detectCandidates', () => {
  it('detects clusters of related assistant tasks', () => {
    const candidates = detectCandidates(nasTasks, { minTasks: 3 })
    expect(candidates).toHaveLength(1)
    expect([...candidates[0].sourceTasks].sort()).toEqual([
      'task_821',
      'task_847',
      'task_864',
    ])
  })

  it('returns nothing when tasks are too sparse', () => {
    const candidates = detectCandidates(
      [task('t1', 'AAA 内容', 'AAA'), task('t2', 'BBB 内容', 'BBB')],
      { minTasks: 3 },
    )
    expect(candidates).toEqual([])
  })

  it('does not chain through a single common term', () => {
    const candidates = detectCandidates(
      [
        task('t1', '部署 网站', '部署'),
        task('t2', '部署 上线', '部署'),
        task('t3', '部署 监控', '部署'),
        task('t4', '部署 日志', '部署'),
      ],
      { minTasks: 3 },
    )
    expect(candidates).toEqual([])
  })
})

describe('suggestCandidate', () => {
  it('suggests a single candidate with a suggested name', () => {
    const candidate = suggestCandidate(nasTasks, { suggestedName: 'homelab' })
    expect(candidate).toBeDefined()
    expect(candidate?.suggestedName).toBe('homelab')
    expect(candidate?.sourceTasks).toEqual(['task_821', 'task_847', 'task_864', 'task_901'])
    expect(candidate?.strongTerms.length).toBeGreaterThan(0)
  })

  it('derives a suggested label from the strongest term (not a final name)', () => {
    const candidate = suggestCandidate(nasTasks)
    expect(candidate).toBeDefined()
    expect(candidate?.suggestedName).toBe(candidate?.strongTerms[0])
    expect(candidate?.suggestedName).not.toBe('')
  })
})

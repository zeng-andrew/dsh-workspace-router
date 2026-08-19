import { describe, expect, it } from 'vitest'
import {
  extractBootstrapTerms,
  workspaceIdentityTerms,
  isRoutable,
  DEFAULT_BOOTSTRAP_MAX_TERMS,
} from '../src/routing/bootstrap.js'

describe('workspaceIdentityTerms', () => {
  it('tokenizes title and path basename (POSIX and Windows)', () => {
    const terms = workspaceIdentityTerms('执行器', 'F:\\dsh-agent-executor')
    expect(terms).toContain('执行')
    expect(terms).toContain('agent')
    expect(terms).toContain('executor')
  })

  it('deduplicates title identical to basename', () => {
    const terms = workspaceIdentityTerms('dsh-agent-executor', 'C:/x/dsh-agent-executor')
    // 'dsh' would appear twice (title + basename) without dedup
    expect(terms.filter((t) => t === 'dsh')).toHaveLength(1)
  })
})

describe('extractBootstrapTerms', () => {
  it('builds an initial profile from identity + seed when there is no session history', () => {
    const terms = extractBootstrapTerms({
      title: 'LOOM',
      path: 'F:\\loom',
      routingSeed: ['串口', 'GPIB', '自动化测试'],
    })
    expect(terms).toContain('loom')
    expect(terms).toContain('gpib')
    expect(terms).toContain('串口')
  })

  it('pulls recurring topics from existing session history', () => {
    const terms = extractBootstrapTerms({
      title: 'dsh-agent-executor',
      path: 'F:\\dsh-agent-executor',
      sessionTexts: [
        '实现 Codex 执行器',
        '增加 Claude Code backend',
        '设计 Executor selector',
      ],
    })
    expect(terms).toContain('codex')
    expect(terms).toContain('executor')
    expect(terms).toContain('执行器')
  })

  it('filters stopwords', () => {
    const terms = extractBootstrapTerms({ title: 'article', sessionTexts: ['这是一个测试'] })
    expect(terms).not.toContain('这个')
    expect(terms).not.toContain('一个')
  })

  it('respects the term cap', () => {
    const terms = extractBootstrapTerms({
      title: 'x',
      sessionTexts: Array.from({ length: 20 }, (_, i) => `keyword${i} 主题${i}`),
      maxTerms: 5,
    })
    expect(terms.length).toBeLessThanOrEqual(5)
  })

  it('exposes a sane default cap', () => {
    expect(DEFAULT_BOOTSTRAP_MAX_TERMS).toBeGreaterThan(0)
  })
})

describe('isRoutable', () => {
  it('routes active and legacy (undefined) profiles', () => {
    expect(isRoutable('active')).toBe(true)
    expect(isRoutable(undefined)).toBe(true)
  })

  it('excludes archived and inactive profiles', () => {
    expect(isRoutable('archived')).toBe(false)
    expect(isRoutable('inactive')).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { Bm25Index } from '../src/routing/bm25.js'
import { tokenize } from '../src/routing/tokenizer.js'

describe('Bm25Index', () => {
  it('ranks documents by term relevance', () => {
    const index = new Bm25Index()
    index.upsert('a', tokenize('串口 GPIB 自动化测试 PyVISA coverage'))
    index.upsert('b', tokenize('写作 标题 新闻 排版 公众号'))

    const results = index.search('GPIB 卡死')
    expect(results[0].docId).toBe('a')
    expect(results[0].score).toBeGreaterThan(0)
  })

  it('returns empty when no term matches', () => {
    const index = new Bm25Index()
    index.upsert('a', tokenize('writing'))
    expect(index.search('zebra')).toEqual([])
  })

  it('supports weighted terms', () => {
    const index = new Bm25Index()
    index.upsert('x', [{ term: 'gpib', weight: 3 }])
    index.upsert('y', [{ term: 'gpib', weight: 1 }])
    const results = index.search('gpib')
    expect(results[0].docId).toBe('x')
  })

  it('removes documents', () => {
    const index = new Bm25Index()
    index.upsert('a', tokenize('gpib'))
    index.remove('a')
    expect(index.search('gpib')).toEqual([])
  })

  it('updates documents and adjusts document frequency', () => {
    const index = new Bm25Index()
    index.upsert('a', tokenize('gpib'))
    index.upsert('b', tokenize('gpib'))
    expect(index.idf('gpib')).toBeCloseTo(Math.log(1.2))

    index.upsert('a', tokenize('serial'))
    expect(index.idf('gpib')).toBeCloseTo(Math.log(2))
  })
})

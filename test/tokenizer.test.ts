import { describe, expect, it } from 'vitest'
import { hasCjk, tokenize } from '../src/routing/tokenizer.js'

describe('tokenize', () => {
  it('lowercases and splits english words', () => {
    expect(tokenize('GPIB card Stuck')).toEqual(['gpib', 'card', 'stuck'])
  })

  it('produces 2-3 char n-grams for chinese runs', () => {
    expect(tokenize('卡死问题')).toEqual(['卡死', '死问', '问题', '卡死问', '死问题'])
  })

  it('handles a two-character chinese run as a single bigram', () => {
    expect(tokenize('看看')).toEqual(['看看'])
  })

  it('handles a single chinese character', () => {
    expect(tokenize('卡')).toEqual(['卡'])
  })

  it('handles mixed chinese and english', () => {
    const tokens = tokenize('看看 GPIB 卡死问题')
    expect(tokens).toContain('gpib')
    expect(tokens).toContain('看看')
    expect(tokens).toContain('卡死')
  })

  it('ignores punctuation', () => {
    expect(tokenize('hello, world!')).toEqual(['hello', 'world'])
  })
})

describe('hasCjk', () => {
  it('detects chinese characters', () => {
    expect(hasCjk('GPIB')).toBe(false)
    expect(hasCjk('卡死')).toBe(true)
  })
})

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/u
const WORD_CHAR_RE = /[a-z0-9_]/u

export function isCjkChar(ch: string): boolean {
  return CJK_RE.test(ch)
}

export function hasCjk(text: string): boolean {
  return CJK_RE.test(text)
}

function isWordChar(ch: string): boolean {
  return WORD_CHAR_RE.test(ch)
}

export interface TokenizeOptions {
  /** Minimum n-gram size for CJK runs. Defaults to 2. */
  minGram?: number
  /** Maximum n-gram size for CJK runs. Defaults to 3. */
  maxGram?: number
}

/**
 * Splits text into indexable tokens.
 *
 * - English/digits/underscores -> lowercased word tokens.
 * - Chinese -> 2~3 character n-grams over each contiguous CJK run.
 *
 * A CJK run shorter than `minGram` is emitted as a single token.
 */
export function tokenize(text: string, options: TokenizeOptions = {}): string[] {
  const minGram = options.minGram ?? 2
  const maxGram = options.maxGram ?? 3
  const source = text.toLowerCase()
  const tokens: string[] = []

  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (isCjkChar(ch)) {
      let j = i
      while (j < source.length && isCjkChar(source[j])) j++
      const run = source.slice(i, j)
      if (run.length < minGram) {
        tokens.push(run)
      } else {
        for (let gram = minGram; gram <= maxGram; gram++) {
          for (let k = 0; k + gram <= run.length; k++) {
            tokens.push(run.slice(k, k + gram))
          }
        }
      }
      i = j
    } else if (isWordChar(ch)) {
      let j = i
      while (j < source.length && isWordChar(source[j])) j++
      tokens.push(source.slice(i, j))
      i = j
    } else {
      i++
    }
  }

  return tokens
}

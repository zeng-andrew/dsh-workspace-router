import { tokenize } from './tokenizer.js'

export interface TermWeight {
  term: string
  weight: number
}

export interface Bm25Options {
  /** Term frequency saturation. Defaults to 1.2. */
  k1?: number
  /** Length normalization. Defaults to 0.75. */
  b?: number
}

export interface SearchResult {
  docId: string
  score: number
}

interface IndexedDoc {
  tf: Map<string, number>
  length: number
}

/**
 * A sparse BM25 index over weighted documents.
 *
 * Each document is a sequence of terms with optional weights. A weight > 1 is
 * applied as weighted term frequency, i.e. it *approximates* field importance
 * via token replication: a term with weight 3 contributes like the term
 * repeated 3 times. Because BM25 saturates tf, the resulting boost is not a
 * strict linear multiplier of the unweighted score. That is an acceptable
 * first-pass routing signal (see `DEFAULT_FIELD_WEIGHTS`).
 */
export class Bm25Index {
  private readonly docs = new Map<string, IndexedDoc>()
  private readonly df = new Map<string, number>()
  private readonly k1: number
  private readonly b: number

  constructor(options: Bm25Options = {}) {
    this.k1 = options.k1 ?? 1.2
    this.b = options.b ?? 0.75
  }

  get size(): number {
    return this.docs.size
  }

  private averageLength(): number {
    if (this.docs.size === 0) return 0
    let sum = 0
    for (const doc of this.docs.values()) sum += doc.length
    return sum / this.docs.size
  }

  private incrementDf(term: string): void {
    this.df.set(term, (this.df.get(term) ?? 0) + 1)
  }

  private decrementDf(term: string): void {
    const count = (this.df.get(term) ?? 0) - 1
    if (count <= 0) this.df.delete(term)
    else this.df.set(term, count)
  }

  /** Adds or replaces a document. */
  upsert(docId: string, terms: Iterable<string | TermWeight>): void {
    const previous = this.docs.get(docId)
    const tf = new Map<string, number>()
    const seen = new Set<string>()
    let length = 0

    for (const item of terms) {
      const term = typeof item === 'string' ? item : item.term
      const weight = typeof item === 'string' ? 1 : item.weight
      if (!term || weight <= 0) continue
      tf.set(term, (tf.get(term) ?? 0) + weight)
      seen.add(term)
      length += weight
    }

    for (const term of seen) {
      if (!previous || !previous.tf.has(term)) this.incrementDf(term)
    }
    if (previous) {
      for (const term of previous.tf.keys()) {
        if (!tf.has(term)) this.decrementDf(term)
      }
    }

    this.docs.set(docId, { tf, length })
  }

  /** Removes a document. */
  remove(docId: string): void {
    const doc = this.docs.get(docId)
    if (!doc) return
    for (const term of doc.tf.keys()) this.decrementDf(term)
    this.docs.delete(docId)
  }

  /** Inverse document frequency for a term. */
  idf(term: string): number {
    const documentFrequency = this.df.get(term) ?? 0
    if (documentFrequency === 0) return 0
    const n = this.docs.size
    return Math.log(1 + (n - documentFrequency + 0.5) / (documentFrequency + 0.5))
  }

  /** Scores a document against query terms (duplicate query terms counted once). */
  score(docId: string, queryTerms: Iterable<string>): number {
    const doc = this.docs.get(docId)
    if (!doc) return 0
    const average = this.averageLength()
    const n = this.docs.size
    const seen = new Set<string>()
    let score = 0

    for (const term of queryTerms) {
      if (seen.has(term)) continue
      seen.add(term)
      const tf = doc.tf.get(term) ?? 0
      if (tf === 0) continue
      const documentFrequency = this.df.get(term) ?? 0
      if (documentFrequency === 0) continue
      const idf = Math.log(1 + (n - documentFrequency + 0.5) / (documentFrequency + 0.5))
      const lengthNorm = average > 0 ? doc.length / average : 1
      const denominator = tf + this.k1 * (1 - this.b + this.b * lengthNorm)
      score += (idf * tf * (this.k1 + 1)) / denominator
    }
    return score
  }

  /** Searches, returning documents ranked by descending score. */
  search(query: string | Iterable<string>, options: { topK?: number } = {}): SearchResult[] {
    const queryTerms = typeof query === 'string' ? tokenize(query) : [...query]
    const results: SearchResult[] = []
    for (const docId of this.docs.keys()) {
      const s = this.score(docId, queryTerms)
      if (s > 0) results.push({ docId, score: s })
    }
    results.sort((a, b) => b.score - a.score)
    const topK = options.topK ?? results.length
    return results.slice(0, topK)
  }
}

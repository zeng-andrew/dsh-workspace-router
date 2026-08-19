import { tokenize } from '../routing/tokenizer.js'
import type { ProjectCandidate, TaskRecord } from '../types.js'

export interface FormationOptions {
  /** Minimum cluster size to form a candidate. Defaults to 3 for detection, 1 for suggestion. */
  minTasks?: number
  /** Shared (non-rare) terms required to connect two tasks. Defaults to 2. */
  minSharedTerms?: number
  /** A term appearing in at most this many tasks counts as "rare" and connects with a single shared hit. Defaults to 2. */
  rareTermMaxTasks?: number
  /** Max number of strong terms to keep as routing seed. Defaults to 10. */
  maxStrongTerms?: number
  /** Extra stopwords to ignore. */
  stopwords?: Iterable<string>
  /** Explicit candidate name; otherwise derived from the strongest term. */
  suggestedName?: string
}

/** Shared stopwords reused by formation and bootstrap fingerprint extraction. */
export const DEFAULT_STOPWORDS: ReadonlySet<string> = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'on', 'with', 'at', 'by',
  'is', 'are', 'was', 'were', 'it', 'this', 'that', 'my', 'our', 'your',
  '的', '了', '和', '是', '在', '与', '及', '或', '我', '你', '他', '她', '它', '们',
  '这', '那', '要', '做', '一个', '这个', '那个', '以及', '或者', '进行',
])

function buildStopwords(stopwords?: Iterable<string>): Set<string> {
  return new Set([...DEFAULT_STOPWORDS, ...(stopwords ?? [])])
}

function taskTerms(task: TaskRecord): Set<string> {
  const terms = new Set<string>()
  for (const term of tokenize(task.request)) terms.add(term)
  for (const term of tokenize(task.summary)) terms.add(term)
  return terms
}

export interface TermStat {
  term: string
  /** Number of distinct tasks in which the term appears (task document frequency). */
  taskCount: number
}

/** Ranks terms by how many distinct tasks mention them (stopwords removed). */
export function extractSeedTerms(
  tasks: Iterable<TaskRecord>,
  options: FormationOptions = {},
): TermStat[] {
  const stopwords = buildStopwords(options.stopwords)
  const counts = new Map<string, number>()
  for (const task of tasks) {
    for (const term of taskTerms(task)) {
      if (stopwords.has(term)) continue
      counts.set(term, (counts.get(term) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([term, taskCount]) => ({ term, taskCount }))
    .sort((a, b) => b.taskCount - a.taskCount || a.term.localeCompare(b.term))
}

function strongTermsForTasks(tasks: TaskRecord[], options: FormationOptions): string[] {
  const max = options.maxStrongTerms ?? 10
  return extractSeedTerms(tasks, options)
    .slice(0, max)
    .map((stat) => stat.term)
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`
}

function splitPairKey(key: string): [string, string] {
  const parts = key.split('\u0000')
  return [parts[0], parts[1]]
}

/**
 * Builds the task-pair edges used for clustering.
 *
 * Two tasks are connected when they share:
 * - at least `minSharedTerms` (default 2) terms, OR
 * - at least one "rare" term (a term appearing in `rareTermMaxTasks` tasks or
 *   fewer — a high-discrimination token like a protocol or device id).
 *
 * Requiring more than a single ordinary shared term avoids the classic
 * union-find chaining effect (A-B, B-C, C-D collapse into one domain).
 */
export function buildTaskEdges(
  tasks: Iterable<TaskRecord>,
  options: FormationOptions = {},
): Array<[string, string]> {
  const list = [...tasks]
  const minSharedTerms = options.minSharedTerms ?? 2
  const rareTermMaxTasks = options.rareTermMaxTasks ?? 2
  const stopwords = buildStopwords(options.stopwords)

  const termTasks = new Map<string, Set<string>>()
  for (const task of list) {
    for (const term of taskTerms(task)) {
      if (stopwords.has(term)) continue
      let ids = termTasks.get(term)
      if (!ids) {
        ids = new Set()
        termTasks.set(term, ids)
      }
      ids.add(task.taskId)
    }
  }

  const sharedCount = new Map<string, number>()
  const hasRare = new Set<string>()
  for (const ids of termTasks.values()) {
    if (ids.size < 2) continue
    const rare = ids.size <= rareTermMaxTasks
    const arr = [...ids]
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const key = pairKey(arr[i], arr[j])
        sharedCount.set(key, (sharedCount.get(key) ?? 0) + 1)
        if (rare) hasRare.add(key)
      }
    }
  }

  const edges: Array<[string, string]> = []
  for (const [key, count] of sharedCount) {
    if (hasRare.has(key) || count >= minSharedTerms) edges.push(splitPairKey(key))
  }
  return edges
}

/**
 * Detects candidate projects by clustering tasks that share recurring terms
 * (union-find over the edges from {@link buildTaskEdges}). Each cluster with at
 * least `minTasks` tasks becomes a candidate.
 */
export function detectCandidates(
  tasks: Iterable<TaskRecord>,
  options: FormationOptions = {},
): ProjectCandidate[] {
  const list = [...tasks]
  const minTasks = options.minTasks ?? 3

  const parent = new Map<string, string>()
  const find = (x: string): string => {
    const p = parent.get(x)
    if (p === undefined) {
      parent.set(x, x)
      return x
    }
    if (p === x) return x
    const root = find(p)
    parent.set(x, root)
    return root
  }
  const union = (a: string, b: string): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }

  for (const [a, b] of buildTaskEdges(list, options)) union(a, b)

  const groups = new Map<string, TaskRecord[]>()
  for (const task of list) {
    const root = find(task.taskId)
    const bucket = groups.get(root) ?? []
    bucket.push(task)
    groups.set(root, bucket)
  }

  const candidates: ProjectCandidate[] = []
  for (const group of groups.values()) {
    if (group.length < minTasks) continue
    const terms = strongTermsForTasks(group, options)
    candidates.push({
      suggestedName: (options.suggestedName ?? terms[0] ?? 'candidate').toLowerCase(),
      sourceTasks: group.map((t) => t.taskId),
      strongTerms: terms,
    })
  }
  candidates.sort((a, b) => b.sourceTasks.length - a.sourceTasks.length)
  return candidates
}

/**
 * Builds a single candidate from a set of tasks (explicit formation).
 * Returns undefined when there are too few tasks.
 */
export function suggestCandidate(
  tasks: Iterable<TaskRecord>,
  options: FormationOptions = {},
): ProjectCandidate | undefined {
  const list = [...tasks]
  if (list.length === 0) return undefined
  const minTasks = options.minTasks ?? 1
  if (list.length < minTasks) return undefined

  const terms = strongTermsForTasks(list, options)
  return {
    suggestedName: (options.suggestedName ?? terms[0] ?? 'candidate').toLowerCase(),
    sourceTasks: list.map((t) => t.taskId),
    strongTerms: terms,
  }
}

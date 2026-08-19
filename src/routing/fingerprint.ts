import { tokenize } from './tokenizer.js'
import { pathBasename } from '../util/path.js'
import type { ProjectProfile, TaskRecord } from '../types.js'
import type { TermWeight } from './bm25.js'

export interface FieldWeights {
  alias?: number
  seed?: number
  request?: number
  summary?: number
  /** Bootstrap Fingerprint terms (workspace identity + session history). */
  bootstrap?: number
}

/**
 * Initial, empirical per-field weights. These are approximations implemented
 * via token replication, not a protocol — tune them against real mis-routing
 * later. Explicit alias hits are handled by the alias router directly, so
 * these weights only help fuzzy (non-exact) matching.
 */
export const DEFAULT_FIELD_WEIGHTS: Required<FieldWeights> = {
  alias: 3,
  seed: 2,
  request: 1.5,
  summary: 1,
  bootstrap: 1.5,
}

/**
 * Builds the weighted terms that describe one project for routing.
 *
 * ```text
 * Routing Fingerprint = Bootstrap Fingerprint + Task Fingerprint
 * ```
 *
 * Bootstrap (cold-start): workspace identity (`id`/`title`/path basename) +
 * explicit aliases + routing seed + `bootstrapTerms` extracted from the
 * workspace's existing session history.
 *
 * Task (accumulated): `request + summary` of every recorded task.
 *
 * The task portion is rebuilt from the task index, so the fingerprint improves
 * as a project completes more real work; the bootstrap portion carries it
 * until then.
 */
export function buildFingerprintTerms(
  project: ProjectProfile,
  tasks: Iterable<TaskRecord>,
  weights: FieldWeights = DEFAULT_FIELD_WEIGHTS,
): TermWeight[] {
  const w = { ...DEFAULT_FIELD_WEIGHTS, ...weights }
  const terms: TermWeight[] = []

  for (const token of tokenize(project.id)) terms.push({ term: token, weight: w.alias })
  for (const alias of project.aliases) {
    for (const token of tokenize(alias)) terms.push({ term: token, weight: w.alias })
  }
  for (const seed of project.routingSeed) {
    for (const token of tokenize(seed)) terms.push({ term: token, weight: w.seed })
  }
  if (project.title) {
    for (const token of tokenize(project.title)) terms.push({ term: token, weight: w.bootstrap })
  }
  if (project.workspacePath) {
    const base = pathBasename(project.workspacePath)
    if (base && base !== project.title) {
      for (const token of tokenize(base)) terms.push({ term: token, weight: w.bootstrap })
    }
  }
  for (const term of project.bootstrapTerms ?? []) {
    for (const token of tokenize(term)) terms.push({ term: token, weight: w.bootstrap })
  }
  for (const task of tasks) {
    for (const token of tokenize(task.request)) terms.push({ term: token, weight: w.request })
    for (const token of tokenize(task.summary)) terms.push({ term: token, weight: w.summary })
  }

  return terms
}

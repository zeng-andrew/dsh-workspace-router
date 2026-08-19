import { tokenize } from './tokenizer.js'
import { DEFAULT_STOPWORDS } from '../formation/project-candidate.js'
import { pathBasename } from '../util/path.js'
import type { RouteStatus } from '../types.js'

/**
 * Cold-start routing helpers.
 *
 * A workspace that just entered the router may have no task history, so its
 * routing fingerprint is split in two:
 *
 * ```text
 * Routing Fingerprint = Bootstrap Fingerprint + Task Fingerprint
 * ```
 *
 * The Bootstrap Fingerprint answers "what is this workspace roughly about,
 * before it has done any real work?" from the workspace identity (title/path),
 * the user-provided aliases/seeds, and — for pre-existing workspaces — the
 * topics visible in its existing session history. The Task Fingerprint then
 * takes over as real recorded tasks accumulate.
 */

/** Default max terms kept in a Bootstrap Fingerprint. */
export const DEFAULT_BOOTSTRAP_MAX_TERMS = 24

export interface BootstrapInput {
  /** Workspace display title (identity). */
  title?: string
  /** Canonical workspace directory path (identity). */
  path?: string
  /** User-provided common names for the workspace. */
  aliases?: Iterable<string>
  /** Explicit responsibility keywords. */
  routingSeed?: Iterable<string>
  /**
   * Plain text pulled from the workspace's existing session history
   * (user requests / assistant replies). Optional — a fresh workspace with no
   * sessions simply falls back to identity + aliases + seed.
   */
  sessionTexts?: Iterable<string>
  /** Maximum number of terms to keep. Defaults to {@link DEFAULT_BOOTSTRAP_MAX_TERMS}. */
  maxTerms?: number
  /** Extra stopwords to ignore. */
  stopwords?: Iterable<string>
}

function buildStopwords(stopwords?: Iterable<string>): Set<string> {
  return new Set([...DEFAULT_STOPWORDS, ...(stopwords ?? [])])
}

/**
 * Identity tokens of a workspace: its display title plus the basename of its
 * canonical path (e.g. `dsh-agent-executor`). These are always part of the
 * Bootstrap Fingerprint so even a completely empty workspace is routable by
 * its own name.
 */
export function workspaceIdentityTerms(title: string | undefined, path: string | undefined): string[] {
  const terms: string[] = []
  if (title) terms.push(...tokenize(title))
  if (path) {
    const base = pathBasename(path)
    if (base && base !== title) terms.push(...tokenize(base))
  }
  return terms
}

/**
 * Builds the Bootstrap Fingerprint: stopword-filtered, frequency-ranked terms
 * drawn from identity + aliases + routing seed + session history.
 *
 * The result is a stable, bounded term list stored on the routing profile
 * (transparency: `project_list` shows what the router currently believes the
 * workspace is about). Task history is intentionally NOT included — that is
 * the Task Fingerprint's job.
 */
export function extractBootstrapTerms(input: BootstrapInput): string[] {
  const maxTerms = input.maxTerms ?? DEFAULT_BOOTSTRAP_MAX_TERMS
  const stopwords = buildStopwords(input.stopwords)
  const counts = new Map<string, number>()

  const add = (text: string, boost = 1): void => {
    for (const term of tokenize(text)) {
      if (stopwords.has(term)) continue
      counts.set(term, (counts.get(term) ?? 0) + boost)
    }
  }

  for (const term of workspaceIdentityTerms(input.title, input.path)) add(term, 3)
  for (const alias of input.aliases ?? []) add(alias, 2)
  for (const seed of input.routingSeed ?? []) add(seed, 2)
  for (const text of input.sessionTexts ?? []) add(text, 1)

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxTerms)
    .map(([term]) => term)
}

/**
 * Whether a routing profile participates in automatic routing. `undefined`
 * (legacy profiles) and `'active'` route; `'archived'` and `'inactive'` do not.
 */
export function isRoutable(status: RouteStatus | undefined): boolean {
  return status === undefined || status === 'active'
}

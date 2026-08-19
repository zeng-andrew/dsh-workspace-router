import { Bm25Index } from './bm25.js'
import type { Bm25Options } from './bm25.js'
import { matchAliases } from './alias-router.js'
import { buildFingerprintTerms } from './fingerprint.js'
import type { FieldWeights } from './fingerprint.js'
import { isRoutable } from './bootstrap.js'
import type { ProjectStore } from '../storage/store.js'
import type { ProjectProfile, RouteCandidate, RouteDecision, TaskRecord } from '../types.js'

export interface RouterOptions {
  /** Minimum BM25 score to accept a fingerprint match. Defaults to 0.3. */
  threshold?: number
  fieldWeights?: FieldWeights
  bm25?: Bm25Options
}

/**
 * Multi-level router: explicit alias -> routing fingerprint (BM25) -> assistant.
 * The fingerprint index is lazily rebuilt when the underlying data changes.
 *
 * Only `active` routing profiles participate (see {@link isRoutable}):
 * `archived` workspaces exit the candidate set until restored, and `inactive`
 * profiles whose underlying workspace disappeared are never routed.
 */
export class ProjectRouter {
  private readonly store: ProjectStore
  private readonly threshold: number
  private readonly fieldWeights: FieldWeights
  private readonly bm25Options: Bm25Options
  private index: Bm25Index
  private dirty = true

  constructor(store: ProjectStore, options: RouterOptions = {}) {
    this.store = store
    this.threshold = options.threshold ?? 0.3
    this.fieldWeights = options.fieldWeights ?? {}
    this.bm25Options = options.bm25 ?? {}
    this.index = new Bm25Index(this.bm25Options)
  }

  /** Marks the fingerprint index stale; it is rebuilt on the next `route`. */
  invalidate(): void {
    this.dirty = true
  }

  /** Projects that currently participate in routing (status active/undefined). */
  private routable(projects: ProjectProfile[]): ProjectProfile[] {
    return projects.filter((p) => isRoutable(p.status))
  }

  /** Rebuilds the per-project routing fingerprint from projects + tasks. */
  async rebuild(): Promise<void> {
    const [projects, tasks] = await Promise.all([
      this.store.listProjects(),
      this.store.listTasks(),
    ])
    const tasksByProject = new Map<string, TaskRecord[]>()
    for (const task of tasks) {
      const bucket = tasksByProject.get(task.projectId) ?? []
      bucket.push(task)
      tasksByProject.set(task.projectId, bucket)
    }

    this.index = new Bm25Index(this.bm25Options)
    for (const project of this.routable(projects)) {
      const terms = buildFingerprintTerms(
        project,
        tasksByProject.get(project.id) ?? [],
        this.fieldWeights,
      )
      this.index.upsert(project.id, terms)
    }
    this.dirty = false
  }

  async route(message: string): Promise<RouteDecision> {
    const all = await this.store.listProjects()
    const projects = this.routable(all)

    // 1. explicit project id / alias
    const aliasMatches = matchAliases(message, projects)
    if (aliasMatches.length > 0) {
      const candidates: RouteCandidate[] = aliasMatches.map((m) => ({
        projectId: m.projectId,
        score: 1,
      }))
      return {
        projectId: aliasMatches[0].projectId,
        score: 1,
        method: 'alias',
        candidates,
      }
    }

    // 2. routing fingerprint (bootstrap + aliases + seed + task history)
    if (this.dirty) await this.rebuild()

    const results = this.index.search(message)
    const candidates: RouteCandidate[] = results.map((r) => ({
      projectId: r.docId,
      score: r.score,
    }))
    const top = candidates[0]
    if (top && top.score >= this.threshold) {
      return { projectId: top.projectId, score: top.score, method: 'fingerprint', candidates }
    }

    // 3. assistant fallback
    return { projectId: null, score: top?.score ?? 0, method: 'assistant', candidates }
  }
}

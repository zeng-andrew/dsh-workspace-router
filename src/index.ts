import { MemoryProjectStore } from './storage/memory-store.js'
import type { ProjectStore } from './storage/store.js'
import { ProjectRegistry } from './project/registry.js'
import { ConversationFocusManager } from './focus/conversation-focus.js'
import { ProjectRouter } from './routing/router.js'
import type { RouterOptions } from './routing/router.js'
import { TaskIndex } from './task/task-index.js'
import { TaskQuery } from './task/task-query.js'
import { ArtifactRegistry } from './artifact/artifact-ref.js'
import { buildTaskEdges, detectCandidates, suggestCandidate } from './formation/project-candidate.js'
import type { FormationOptions } from './formation/project-candidate.js'
import type { Clock, IdGenerator } from './util/ids.js'
import { randomId } from './util/ids.js'
import type {
  ArtifactRef,
  ProjectCandidate,
  ProjectProfile,
  RouteDecision,
  TaskOutcome,
  TaskRecord,
} from './types.js'

export interface OpenProjectOptions {
  conversationKey?: string
  sessionId?: string
}

export interface RecordTaskInput {
  request: string
  summary: string
  projectId?: string
  sessionId?: string
  conversationKey?: string
  outcome?: TaskOutcome
  artifacts?: string[]
}

export interface PublishArtifactInput {
  ownerWorkspaceId: string
  path: string
  taskId?: string
  artifactId?: string
}

export interface ProjectSystemOptions {
  store?: ProjectStore
  /** Project id that holds unassigned/general tasks. Defaults to `"assistant"`. */
  assistantProjectId?: string
  router?: RouterOptions
  idGenerator?: IdGenerator
  sessionIdGenerator?: IdGenerator
  clock?: Clock
}

/**
 * The project layer facade, composing registry, focus, routing, tasks,
 * artifacts and formation behind the design-document interfaces:
 * `project.list/open/route/release`, `task.record`, `artifact.publish/resolve`.
 */
export class ProjectSystem {
  readonly store: ProjectStore
  readonly projects: ProjectRegistry
  readonly focus: ConversationFocusManager
  readonly router: ProjectRouter
  readonly tasks: TaskIndex
  readonly taskQuery: TaskQuery
  readonly artifacts: ArtifactRegistry

  private readonly assistantProjectId: string
  private readonly generateSessionId: IdGenerator

  constructor(options: ProjectSystemOptions = {}) {
    this.store = options.store ?? new MemoryProjectStore()
    const idGenerator = options.idGenerator ?? randomId('id')
    this.generateSessionId = options.sessionIdGenerator ?? randomId('session')
    this.assistantProjectId = options.assistantProjectId ?? 'assistant'

    this.projects = new ProjectRegistry(this.store)
    this.focus = new ConversationFocusManager(this.store, options.clock)
    this.router = new ProjectRouter(this.store, options.router)
    this.tasks = new TaskIndex(this.store, idGenerator, options.clock)
    this.taskQuery = new TaskQuery(this.store)
    this.artifacts = new ArtifactRegistry(this.store, idGenerator, options.clock)
  }

  // --- project ---

  async listProjects(): Promise<ProjectProfile[]> {
    return this.projects.list()
  }

  async getProject(id: string): Promise<ProjectProfile | undefined> {
    return this.projects.get(id)
  }

  async registerProject(profile: ProjectProfile): Promise<ProjectProfile> {
    const saved = await this.projects.register(profile)
    this.router.invalidate()
    return saved
  }

  async removeProject(id: string): Promise<boolean> {
    const removed = await this.projects.remove(id)
    if (removed) this.router.invalidate()
    return removed
  }

  /** Opens a project, creating a session and (optionally) binding a conversation. */
  async open(projectId: string, options: OpenProjectOptions = {}): Promise<{ projectId: string; sessionId: string }> {
    const project = await this.projects.get(projectId)
    if (!project) throw new Error(`Unknown project: ${projectId}`)
    const sessionId = options.sessionId ?? this.generateSessionId()
    if (options.conversationKey !== undefined) {
      await this.focus.set(options.conversationKey, projectId, sessionId)
    }
    return { projectId, sessionId }
  }

  async route(message: string): Promise<RouteDecision> {
    return this.router.route(message)
  }

  /** Releases a conversation's focus back to the assistant. Returns true if it was set. */
  async release(conversationKey: string): Promise<boolean> {
    return this.focus.release(conversationKey)
  }

  /**
   * Archives a project: it keeps its workspace, sessions, tasks and files, but
   * exits the automatic routing candidate set until {@link restoreProject}.
   */
  async archiveProject(id: string): Promise<ProjectProfile | undefined> {
    return this.updateProject(id, { status: 'archived' })
  }

  /** Restores an archived (or inactive) project back into automatic routing. */
  async restoreProject(id: string): Promise<ProjectProfile | undefined> {
    return this.updateProject(id, { status: 'active' })
  }

  /**
   * Updates a project's explicit routing overrides (aliases, routing seed,
   * preset) or its route status. Returns the updated profile, or undefined
   * when the project is unknown.
   */
  async updateProject(
    id: string,
    patch: Partial<Pick<ProjectProfile, 'aliases' | 'routingSeed' | 'presetId' | 'status' | 'title'>>,
  ): Promise<ProjectProfile | undefined> {
    const current = await this.projects.get(id)
    if (!current) return undefined
    const updated: ProjectProfile = { ...current, ...patch }
    await this.projects.register(updated)
    this.router.invalidate()
    return updated
  }

  // --- task ---

  /**
   * Records a completed task. `projectId` may be resolved from an active
   * focus when a `conversationKey` is supplied.
   */
  async recordTask(input: RecordTaskInput): Promise<TaskRecord> {
    let projectId = input.projectId
    let sessionId = input.sessionId
    if (input.conversationKey !== undefined) {
      const current = await this.focus.get(input.conversationKey)
      if (current) {
        projectId = projectId ?? current.projectId
        sessionId = sessionId ?? current.sessionId
      }
    }
    if (projectId === undefined) {
      throw new Error('recordTask requires projectId, or a conversationKey with an active focus')
    }

    const record = await this.tasks.record({
      projectId,
      sessionId: sessionId ?? '',
      request: input.request,
      summary: input.summary,
      outcome: input.outcome,
      artifacts: input.artifacts,
    })
    this.router.invalidate()
    return record
  }

  // --- artifact ---

  async publishArtifact(input: PublishArtifactInput): Promise<ArtifactRef> {
    return this.artifacts.publish(input)
  }

  async resolveArtifact(ref: ArtifactRef | string): Promise<ArtifactRef | undefined> {
    return this.artifacts.resolve(ref)
  }

  // --- formation ---

  /**
   * Discovers candidate projects from unassigned (assistant) tasks.
   * When `options.suggestedName` is set, a single candidate is suggested from
   * all assistant tasks; otherwise clusters are detected automatically.
   */
  async suggestProjects(options: FormationOptions = {}): Promise<ProjectCandidate[]> {
    const tasks = await this.tasks.list()
    const assistantTasks = tasks.filter((t) => t.projectId === this.assistantProjectId)
    if (options.suggestedName !== undefined) {
      const candidate = suggestCandidate(assistantTasks, options)
      return candidate ? [candidate] : []
    }
    return detectCandidates(assistantTasks, options)
  }
}

// Public exports

export { MemoryProjectStore } from './storage/memory-store.js'
export type { ProjectStore } from './storage/store.js'

export { ProjectRegistry } from './project/registry.js'
export { ConversationFocusManager } from './focus/conversation-focus.js'

export { tokenize, hasCjk, isCjkChar } from './routing/tokenizer.js'
export type { TokenizeOptions } from './routing/tokenizer.js'
export { Bm25Index } from './routing/bm25.js'
export type { Bm25Options, SearchResult, TermWeight } from './routing/bm25.js'
export { matchAliases } from './routing/alias-router.js'
export type { AliasMatch } from './routing/alias-router.js'
export { buildFingerprintTerms, DEFAULT_FIELD_WEIGHTS } from './routing/fingerprint.js'
export type { FieldWeights } from './routing/fingerprint.js'
export {
  extractBootstrapTerms,
  workspaceIdentityTerms,
  isRoutable,
  DEFAULT_BOOTSTRAP_MAX_TERMS,
} from './routing/bootstrap.js'
export type { BootstrapInput } from './routing/bootstrap.js'
export { ProjectRouter } from './routing/router.js'
export type { RouterOptions } from './routing/router.js'

export { TaskIndex } from './task/task-index.js'
export type { RecordTaskInput as TaskIndexRecordInput } from './task/task-index.js'
export { TaskQuery } from './task/task-query.js'
export type { TaskSearchOptions } from './task/task-query.js'

export { ArtifactRegistry, toUri, parseUri } from './artifact/artifact-ref.js'
export type { PublishInput as ArtifactPublishInput, ParsedUri } from './artifact/artifact-ref.js'

export {
  extractSeedTerms,
  buildTaskEdges,
  suggestCandidate,
  detectCandidates,
} from './formation/project-candidate.js'
export type { FormationOptions, TermStat } from './formation/project-candidate.js'

export { randomId, sequentialId, isoClock } from './util/ids.js'
export type { IdGenerator, Clock } from './util/ids.js'

export type {
  ProjectProfile,
  ConversationFocus,
  TaskOutcome,
  TaskRecord,
  ArtifactRef,
  ArtifactRecord,
  RouteMethod,
  RouteCandidate,
  RouteDecision,
  ProjectCandidate,
  RouteStatus,
} from './types.js'

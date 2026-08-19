/**
 * Whether a workspace participates in automatic routing.
 *
 * - `active`   — participates in alias matching + routing fingerprint.
 * - `archived` — workspace itself (sessions, tasks, files) is preserved, but
 *   it exits the automatic routing candidate set until restored.
 * - `inactive` — the underlying DSH workspace no longer exists (deleted from
 *   the workspace registry); kept so the profile can revive if it returns.
 *
 * The workspace registry remains the source of truth for existence; this
 * status only controls routing.
 */
export type RouteStatus = 'active' | 'archived' | 'inactive'

/**
 * Identity of a persistent work domain.
 *
 * Workspace -> project files, knowledge, skills, assets.
 * Agent Preset -> system prompt, tools, model, plugins, permissions.
 *
 * Since v0.2 workspaces are auto-adopted from the DSH workspace registry and
 * no longer require an explicit `registerProject` call. The routing-profile
 * fields below are the router's *additional* view on top of the workspace
 * record: identity (`title`/`workspacePath`), explicit overrides
 * (`aliases`/`routingSeed`/`presetId`), the cold-start Bootstrap Fingerprint
 * (`bootstrapTerms`, derived from identity + session history) and `status`.
 */
export interface ProjectProfile {
  id: string
  workspaceId: string
  presetId: string
  aliases: string[]
  routingSeed: string[]
  /** Routing participation status. Defaults to `active`. */
  status?: RouteStatus
  /** Workspace display title (identity). */
  title?: string
  /** Canonical workspace directory path (identity). */
  workspacePath?: string
  /**
   * Bootstrap Fingerprint: terms extracted from the workspace identity and its
   * existing session history, giving a brand-new workspace a base routing
   * profile before any task is recorded. Grows/updates via Task Fingerprint.
   */
  bootstrapTerms?: string[]
  /** ISO-8601 instant when the router auto-adopted this workspace. */
  adoptedAt?: string
}

/** Which project session an external conversation is currently bound to. */
export interface ConversationFocus {
  conversationKey: string
  projectId: string
  sessionId: string
  updatedAt: string
}

export type TaskOutcome = 'accepted' | 'rejected' | 'pending' | (string & {})

/** A completed unit of work and its outcome. */
export interface TaskRecord {
  taskId: string
  projectId: string
  sessionId: string
  request: string
  summary: string
  outcome: TaskOutcome
  artifacts: string[]
  createdAt: string
}

/** An explicit cross-project artifact reference. */
export interface ArtifactRef {
  id: string
  ownerWorkspaceId: string
  path: string
  taskId?: string
}

/** Persisted form of an artifact reference. */
export interface ArtifactRecord {
  artifactId: string
  ownerWorkspaceId: string
  path: string
  taskId?: string
  createdAt: string
}

export type RouteMethod = 'alias' | 'fingerprint' | 'assistant'

export interface RouteCandidate {
  projectId: string
  score: number
}

export interface RouteDecision {
  projectId: string | null
  score: number
  method: RouteMethod
  candidates: RouteCandidate[]
}

/**
 * A discovered, not-yet-confirmed new work domain. Formation only flags
 * "here is a cluster of related tasks worth a look"; naming it a real Project
 * (id/preset/workspace) is a later decision by the assistant or the user.
 */
export interface ProjectCandidate {
  /** Suggested label derived from the strongest term — not a final name. */
  suggestedName: string
  /** Task ids that formed this candidate. */
  sourceTasks: string[]
  /** Strong terms that would seed routing once the Project is created. */
  strongTerms: string[]
}

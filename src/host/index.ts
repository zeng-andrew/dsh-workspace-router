/**
 * dsh-workspace-router — persistent Cordis plugin row (host composition).
 *
 * Channel-level Focus Router: turns the conversation → session decision into a
 * real DSH capability. Provides the `workspaceRouter` service — a
 * channel-agnostic inbound resolver any channel adapter (dsh-comm, feishu,
 * telegram, …) calls before delivery — plus project-facing tools.
 *
 * Real DSH bindings:
 *   - workspace auto-adoption  → workspaceRegistry.list() (source of truth)
 *   - Bootstrap Fingerprint    → sessionPersistence.inspect() (existing session history)
 *   - project.open             → focus binding (mints a stable session id)
 *   - focus                    → storage backend kv (durable)
 *   - resolveConversation      → pre-delivery recipient chooser (returns a spec)
 *
 * v0.2 routing model (see README "变更" sections):
 *
 *   - Workspaces are AUTO-ADOPTED: creating/owning a DSH workspace is enough —
 *     no manual `project_register` required. The router keeps only ADDITIONAL
 *     routing info (aliases, seed, preset, bootstrap terms, route status).
 *   - Each adopted workspace gets a Routing Profile:
 *       Routing Fingerprint = Bootstrap Fingerprint + Task Fingerprint
 *     Bootstrap comes from workspace identity + aliases/seed + existing session
 *     history (cold start); Task comes from recorded tasks and takes over as
 *     real work accumulates.
 *   - Route status: ACTIVE participates in routing; ARCHIVED keeps the
 *     workspace (sessions/tasks/files) but exits automatic routing until
 *     restored; INACTIVE means the underlying workspace no longer exists.
 *   - Focus continuity first: a focused conversation keeps its session; only an
 *     EXPLICIT alias/id hit on another workspace re-routes (明确跨领域).
 *   - Assistant remains the fallback and the natural incubation entry for new
 *     domains (see project_suggest).
 *
 * The router DECIDES and remembers focus for inbound routing — session/agent
 * creation (model + preset + cwd) is the channel adapter's job. The one
 * exception is `project_invoke` (background invocation): there the router
 * spawns a worker agent in the target project directly.
 */

import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import z from '@deepseek-ai/schemastery'
// Side-effect imports: Context augmentations for the services we consume.
import '@deepseek-ai/dsh-agent-loop'
import '@deepseek-ai/dsh-agent-presets'
import '@deepseek-ai/dsh-storage'
import '@deepseek-ai/dsh-workspace'
import '@deepseek-ai/dsh-session-persistence'
import '@deepseek-ai/dsh-tools'

import {
  tokenize,
  Bm25Index,
  matchAliases,
  buildFingerprintTerms,
  extractBootstrapTerms,
  isRoutable,
  detectCandidates,
  suggestCandidate,
  toUri,
  parseUri,
} from '../index.js'
import { pathBasename } from '../util/path.js'
import type { ProjectProfile, RouteDecision, RouteStatus } from '../types.js'

/** Stable plugin identity (Cordis/DSH loader convention). */
export const name = 'dsh-workspace-router'

export const inject = [
  'workspaceRegistry',
  'sessionPersistence',
  'agentLoop',
  'agentPresets',
  'storage',
  'tools',
] as const

/** Focus record: which project session an external conversation is bound to. */
interface FocusRecord {
  conversationKey: string
  projectId: string
  sessionId: string
  updatedAt: string
}

/**
 * The recipient chosen BEFORE delivery — a spec, not a live agent. The channel
 * adapter creates/resumes the agent from this spec (single owner of session
 * creation + model/preset wiring). `resolveConversation` returns `null` when no
 * project matched (the adapter then delivers to its own default session).
 */
export interface ConversationTarget {
  projectId: string
  workspaceId: string
  workspacePath: string
  presetId: string
  sessionId: string
}

/**
 * A routing profile: the router's additional view on top of a REAL workspace
 * record (which stays the source of truth for existence).
 */
interface StoredProject extends ProjectProfile {
  workspacePath: string
  /** Routing participation: active | archived | inactive. */
  status: RouteStatus
  /** Workspace display title (identity). */
  title: string
  /** Bootstrap Fingerprint terms (identity + session history). */
  bootstrapTerms: string[]
  /** ISO-8601 instant when the router started tracking this workspace. */
  adoptedAt?: string
}

export interface RouterConfig {
  /** Project id that holds unassigned (assistant) tasks. Default "assistant". */
  assistantProjectId?: string
  /** Minimum BM25 score to accept a fingerprint match. Default 0.3. */
  threshold?: number
}

/** Plugin config schema (schemastery), attached to the entrypoint. */
export const Config = z.object({
  assistantProjectId: z.string().default('assistant'),
  threshold: z.number().default(0.3),
})

/** Cap on sessions inspected per workspace during bootstrap fingerprinting. */
const BOOTSTRAP_SESSION_CAP = 15
/** Cap on total session text characters fed to bootstrap fingerprinting. */
const BOOTSTRAP_CHAR_CAP = 4000
/** Reserved kv key holding workspace ids explicitly removed from tracking. */
const REMOVED_KEY = '$removed'

/** Lowercases and slugs a name into a safe project id (e.g. `WeChat-Tweet` -> `wechat-tweet`). */
function sanitizeId(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'workspace'
}

function mintSessionId(): string {
  return `session-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

class RouterSystem {
  private readonly projects = new Map<string, StoredProject>()
  private readonly focuses = new Map<string, FocusRecord>()
  private readonly tasks = new Map<string, unknown>()
  private readonly artifacts = new Map<string, unknown>()
  /** Workspace ids explicitly un-tracked via project_remove (no re-adoption). */
  private readonly removed = new Set<string>()
  /** Project ids currently running async bootstrap extraction. */
  private readonly bootstrapPending = new Set<string>()
  private index = new Bm25Index()
  private dirty = true
  private readonly threshold: number
  private readonly assistantProjectId: string
  private seq = { task: 1, art: 1 }

  constructor(
    private readonly ctx: Context,
    private readonly unit: { putRecord(t: string, k: string, v: unknown): Promise<void>; deleteRecord(t: string, k: string): Promise<void> } | null,
    state: { projects?: Record<string, StoredProject>; focuses?: Record<string, FocusRecord>; artifacts?: Record<string, unknown> },
    config: RouterConfig,
  ) {
    this.threshold = config.threshold ?? 0.3
    this.assistantProjectId = config.assistantProjectId ?? 'assistant'
    const rawProjects = state.projects ?? {}
    this.removed = new Set((rawProjects[REMOVED_KEY] as { ids?: string[] } | undefined)?.ids ?? [])
    for (const [key, value] of Object.entries(rawProjects)) {
      if (key === REMOVED_KEY) continue
      const p = value as StoredProject
      this.projects.set(p.id, {
        ...p,
        status: p.status ?? 'active',
        title: p.title ?? '',
        workspacePath: p.workspacePath ?? '',
        bootstrapTerms: p.bootstrapTerms ?? [],
      })
    }
    for (const f of Object.values(state.focuses ?? {})) this.focuses.set(f.conversationKey, f)
    for (const [k, v] of Object.entries(state.artifacts ?? {})) this.artifacts.set(k, v)
  }

  private now(): string { return new Date().toISOString() }

  private async persistProject(p: StoredProject): Promise<void> {
    if (this.unit) await this.unit.putRecord('projects', p.id, p)
  }

  private async persistRemoved(): Promise<void> {
    if (this.unit) await this.unit.putRecord('projects', REMOVED_KEY, { ids: [...this.removed] })
  }

  // ── ⓪ workspace auto-adoption: workspaceRegistry is the source of truth ──
  // Every route call reconciles the router's profile set with the real
  // workspace registry (in-memory projection, no persistence reads):
  //   - new workspace  → auto-adopt a Routing Profile (ACTIVE) + bootstrap it
  //   - deleted        → mark INACTIVE (stops routing; revives if it returns)
  //   - explicitly removed → tombstoned, not re-adopted until registerProject
  /**
   * Public entry: reconcile profiles with the workspace registry right away
   * (plugin bootstrap), so a freshly created workspace is routable immediately.
   */
  async refresh(): Promise<void> {
    await this.syncFromRegistry()
  }

  private async syncFromRegistry(): Promise<void> {
    let workspaces: readonly Workspace[]
    try {
      workspaces = this.ctx.workspaceRegistry.list()
    } catch {
      return
    }
    const seen = new Set<string>()
    for (const ws of workspaces) {
      const wsId = ws.id as string
      seen.add(wsId)
      if (this.removed.has(wsId)) continue
      const existing = [...this.projects.values()].find((p) => p.workspaceId === wsId)
      if (existing) {
        let changed = false
        if (existing.status === 'inactive') { existing.status = 'active'; changed = true }
        if (existing.title !== ws.title) { existing.title = ws.title; changed = true }
        if (existing.workspacePath !== ws.path) { existing.workspacePath = ws.path; changed = true }
        if (changed) {
          this.dirty = true
          await this.persistProject(existing)
        }
        if (existing.bootstrapTerms.length === 0 && !this.bootstrapPending.has(existing.id)) {
          this.fireBootstrap(existing, ws)
        }
        continue
      }
      const profile = this.adoptWorkspace(ws)
      this.projects.set(profile.id, profile)
      this.dirty = true
      await this.persistProject(profile)
      this.fireBootstrap(profile, ws)
    }
    for (const p of [...this.projects.values()]) {
      if (!seen.has(p.workspaceId) && p.status !== 'inactive') {
        p.status = 'inactive'
        this.dirty = true
        await this.persistProject(p)
      }
    }
  }

  /** Creates a Routing Profile for a discovered workspace. */
  private adoptWorkspace(ws: Workspace): StoredProject {
    const base = sanitizeId(pathBasename(ws.path) || ws.title || 'workspace')
    return {
      id: this.uniqueProjectId(base, ws.id as string),
      workspaceId: ws.id as string,
      workspacePath: ws.path,
      presetId: 'standard',
      aliases: [],
      routingSeed: [],
      status: 'active',
      title: ws.title || pathBasename(ws.path),
      bootstrapTerms: [],
      adoptedAt: this.now(),
    }
  }

  /** Derives a unique project id from the workspace path basename. */
  private uniqueProjectId(base: string, workspaceId: string): string {
    let candidate = base
    let n = 2
    for (;;) {
      const existing = this.projects.get(candidate)
      if (!existing) return candidate
      if (existing.workspaceId === workspaceId) return candidate
      candidate = `${base}-${n++}`
    }
  }

  private sessionPersistence(): { inspect(id: string): Promise<{ meta?: unknown; events: readonly unknown[] }> } | null {
    try {
      return this.ctx.sessionPersistence as never
    } catch {
      return null
    }
  }

  /** First/last user+assistant message texts of a session (bounded). */
  private sessionTexts(events: readonly unknown[]): string[] {
    const all: string[] = []
    for (const ev of events) {
      const e = ev as { type?: string; data?: { message?: { content?: readonly unknown[] } } }
      if (e.type !== 'user/message' && e.type !== 'assistant/message') continue
      const parts: string[] = []
      for (const b of e.data?.message?.content ?? []) {
        const r = b as { type?: string; text?: string }
        if (r.type === 'text' && typeof r.text === 'string' && r.text.trim()) parts.push(r.text)
      }
      if (parts.length) all.push(parts.join('\n'))
    }
    return [...all.slice(0, 2), ...all.slice(-2)]
  }

  /** Fire-and-forget bootstrap extraction that never rejects unhandled. */
  private fireBootstrap(profile: StoredProject, ws: Workspace): void {
    void this.bootstrapProfile(profile, ws).catch(() => { /* enrichment is best-effort */ })
  }

  /**
   * Cold-start enrichment (fire-and-forget): reads the workspace's existing
   * session history and derives the Bootstrap Fingerprint terms, plus the most
   * common agent preset. Runs once per profile, asynchronously, so it never
   * blocks routing — identity + aliases + seed route immediately.
   */
  private async bootstrapProfile(profile: StoredProject, ws: Workspace): Promise<void> {
    if (this.bootstrapPending.has(profile.id)) return
    this.bootstrapPending.add(profile.id)
    try {
      const persistence = this.sessionPersistence()
      const texts: string[] = []
      const presetCounts = new Map<string, number>()
      let chars = 0
      if (persistence) {
        const sessionIds = [...ws.sessionIds].slice(-BOOTSTRAP_SESSION_CAP)
        for (const sid of sessionIds) {
          if (chars >= BOOTSTRAP_CHAR_CAP) break
          try {
            const inspection = await persistence.inspect(sid as never)
            const preset = (inspection.meta as { agentPreset?: string } | undefined)?.agentPreset
            if (preset) presetCounts.set(preset, (presetCounts.get(preset) ?? 0) + 1)
            for (const text of this.sessionTexts(inspection.events)) {
              if (chars >= BOOTSTRAP_CHAR_CAP) break
              texts.push(text)
              chars += text.length
            }
          } catch {
            /* skip unreadable session */
          }
        }
      }
      const terms = extractBootstrapTerms({
        title: profile.title,
        path: profile.workspacePath,
        aliases: profile.aliases,
        routingSeed: profile.routingSeed,
        sessionTexts: texts,
      })
      let changed = false
      if (terms.length > 0) {
        profile.bootstrapTerms = terms
        changed = true
      }
      // Preset derivation only for auto-adopted profiles (explicit choice wins).
      if (profile.adoptedAt) {
        const top = [...presetCounts.entries()].sort((a, b) => b[1] - a[1])[0]
        if (top && profile.presetId !== top[0]) {
          profile.presetId = top[0]
          changed = true
        }
      }
      if (changed) {
        this.dirty = true
        await this.persistProject(profile)
      }
    } finally {
      this.bootstrapPending.delete(profile.id)
    }
  }

  // ── ① register: resolve a REAL workspace and attach explicit routing info ──
  // No longer REQUIRED (workspaces auto-adopt); kept as the explicit
  // management entry: set aliases/seed/preset, or re-track a removed workspace.
  async registerProject(p: { id: string; workspacePath?: string; workspaceId?: string; presetId?: string; aliases?: string[]; routingSeed?: string[]; title?: string }): Promise<StoredProject> {
    let ws
    if (p.workspacePath) ws = await this.ctx.workspaceRegistry.create(p.workspacePath, p.title ?? p.id)
    else if (p.workspaceId) ws = this.ctx.workspaceRegistry.get(p.workspaceId as never)
    if (!ws) throw new Error('workspacePath (existing dir) or workspaceId is required and must resolve')
    const wsId = ws.id as string
    this.removed.delete(wsId)
    await this.persistRemoved()
    const existing = [...this.projects.values()].find((x) => x.workspaceId === wsId)
    if (existing) {
      if (p.aliases) existing.aliases = [...p.aliases]
      if (p.routingSeed) existing.routingSeed = [...p.routingSeed]
      if (p.presetId) existing.presetId = p.presetId
      if (p.title) existing.title = p.title
      existing.status = 'active'
      this.dirty = true
      await this.persistProject(existing)
      return existing
    }
    const profile: StoredProject = {
      id: p.id,
      workspaceId: wsId,
      workspacePath: ws.path,
      presetId: p.presetId ?? 'standard',
      aliases: [...(p.aliases ?? [])],
      routingSeed: [...(p.routingSeed ?? [])],
      status: 'active',
      title: p.title ?? ws.title,
      bootstrapTerms: [],
      adoptedAt: this.now(),
    }
    this.projects.set(profile.id, profile)
    this.dirty = true
    await this.persistProject(profile)
    this.fireBootstrap(profile, ws)
    return profile
  }

  listProjects(): StoredProject[] { return [...this.projects.values()] }

  async archiveProject(projectId: string): Promise<boolean> {
    return this.setStatus(projectId, 'archived')
  }

  async restoreProject(projectId: string): Promise<boolean> {
    return this.setStatus(projectId, 'active')
  }

  private async setStatus(projectId: string, status: RouteStatus): Promise<boolean> {
    const p = this.projects.get(projectId)
    if (!p) return false
    p.status = status
    this.dirty = true
    await this.persistProject(p)
    return true
  }

  /** Explicit management: replace aliases / routing seed / preset / title. */
  async updateProject(projectId: string, patch: { aliases?: string[]; routingSeed?: string[]; presetId?: string; title?: string }): Promise<StoredProject | undefined> {
    const p = this.projects.get(projectId)
    if (!p) return undefined
    if (patch.aliases) p.aliases = [...patch.aliases]
    if (patch.routingSeed) p.routingSeed = [...patch.routingSeed]
    if (patch.presetId) p.presetId = patch.presetId
    if (patch.title) p.title = patch.title
    this.dirty = true
    await this.persistProject(p)
    return p
  }

  // ── remove: delete the routing profile (and optionally the workspace) ──
  async removeProject(projectId: string, deleteWorkspace = false): Promise<boolean> {
    const profile = this.projects.get(projectId)
    if (!profile) return false
    this.projects.delete(projectId)
    if (this.unit) await this.unit.deleteRecord('projects', projectId)
    const staleKeys: string[] = []
    for (const [key, f] of this.focuses) if (f.projectId === projectId) staleKeys.push(key)
    for (const key of staleKeys) {
      this.focuses.delete(key)
      if (this.unit) await this.unit.deleteRecord('focuses', key)
    }
    if (deleteWorkspace) {
      try { await this.ctx.workspaceRegistry.delete(profile.workspaceId as never) } catch { /* keep going */ }
    } else {
      // Workspace stays, but is not auto-adopted again until registerProject.
      this.removed.add(profile.workspaceId)
      await this.persistRemoved()
    }
    this.dirty = true
    return true
  }

  // ── routing (only ACTIVE profiles participate) ──
  private activeProjects(): StoredProject[] {
    return [...this.projects.values()].filter((p) => isRoutable(p.status))
  }

  private rebuild(): void {
    const by = new Map<string, unknown[]>()
    for (const t of this.tasks.values()) {
      const task = t as { projectId: string }
      const b = by.get(task.projectId) ?? []
      b.push(t)
      by.set(task.projectId, b)
    }
    this.index = new Bm25Index()
    for (const p of this.activeProjects()) {
      this.index.upsert(p.id, buildFingerprintTerms(p, (by.get(p.id) ?? []) as never[]))
    }
    this.dirty = false
  }

  async route(message: string): Promise<RouteDecision> {
    await this.syncFromRegistry()
    const projects = this.activeProjects()
    const alias = matchAliases(message, projects)
    if (alias.length > 0) {
      return { projectId: alias[0].projectId, score: 1, method: 'alias', candidates: alias.map((m) => ({ projectId: m.projectId, score: 1 })) }
    }
    if (this.dirty) this.rebuild()
    const candidates = this.index.search(message).map((r) => ({ projectId: r.docId, score: r.score }))
    const top = candidates[0]
    if (top && top.score >= this.threshold) return { projectId: top.projectId, score: top.score, method: 'fingerprint', candidates }
    return { projectId: null, score: top ? top.score : 0, method: 'assistant', candidates }
  }

  // ── ② open: bind a conversation to a project session (mint a stable id) ──
  // The router only DECIDES and remembers focus — it never creates an agent.
  // The channel adapter creates/resumes the agent from the returned spec.
  async open(projectId: string, conversationKey?: string): Promise<ConversationTarget> {
    const profile = this.projects.get(projectId)
    if (!profile) throw new Error('Unknown project: ' + projectId)
    const sessionId = mintSessionId()
    if (conversationKey) {
      const focus: FocusRecord = { conversationKey, projectId, sessionId, updatedAt: this.now() }
      this.focuses.set(conversationKey, focus)
      if (this.unit) await this.unit.putRecord('focuses', conversationKey, focus)
    }
    return { projectId, workspaceId: profile.workspaceId, workspacePath: profile.workspacePath, presetId: profile.presetId, sessionId }
  }

  // ── ④ inbound resolver: choose the recipient BEFORE delivery (channel-agnostic) ──
  // Returns null when no project matched; the channel adapter then falls back
  // to its own default session.
  async resolveConversation(channel: string, conversationId: string, message: string): Promise<ConversationTarget | null> {
    const decision = await this.route(message)
    const key = `${channel}:${conversationId}`
    const focus = this.focuses.get(key)
    if (focus) {
      const profile = this.projects.get(focus.projectId)
      if (profile && profile.status !== 'inactive') {
        // 连续性优先：默认继续当前 Session。
        // 明确跨领域：用户显式点名了另一个 Workspace 的 id/别名 → 释放旧 Focus，重新路由。
        if (decision.method === 'alias' && decision.projectId && decision.projectId !== focus.projectId) {
          this.release(key)
          return this.open(decision.projectId, key)
        }
        return { projectId: profile.id, workspaceId: profile.workspaceId, workspacePath: profile.workspacePath, presetId: profile.presetId, sessionId: focus.sessionId }
      }
      // Focus 指向的 Workspace 已不存在 → 释放并重新路由。
      this.focuses.delete(key)
      if (this.unit) await this.unit.deleteRecord('focuses', key)
    }
    if (decision.projectId && decision.method !== 'assistant') {
      return await this.open(decision.projectId, key)
    }
    return null
  }

  release(conversationKey: string): boolean {
    const ok = this.focuses.has(conversationKey)
    this.focuses.delete(conversationKey)
    if (ok && this.unit) void this.unit.deleteRecord('focuses', conversationKey)
    return ok
  }

  getFocus(k: string): FocusRecord | undefined { return this.focuses.get(k) }
  listFocuses(): FocusRecord[] { return [...this.focuses.values()] }

  // ── background invocation: spawn a worker agent in another project ──
  private readDefaultModel(): { provider?: string; model?: string } {
    try {
      const settings = this.ctx.get('settings') as { get(ns: string): unknown } | undefined
      if (!settings) return {}
      const raw = settings.get('agent-default-model') as { provider?: string; model?: string } | undefined
      if (!raw || !raw.provider || !raw.model) return {}
      return { provider: raw.provider, model: raw.model }
    } catch {
      return {}
    }
  }

  private latestAssistantText(events: readonly unknown[], sinceSeq: number): string | null {
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i] as { type?: string; seq?: number; data?: { message?: { content?: readonly unknown[] } } }
      if (ev.type !== 'assistant/message' || (ev.seq ?? 0) < sinceSeq) continue
      const parts: string[] = []
      for (const b of ev.data?.message?.content ?? []) {
        const r = b as { type?: string; text?: string }
        if (r.type === 'text' && typeof r.text === 'string' && r.text.trim()) parts.push(r.text)
      }
      if (parts.length === 0) return null
      return parts.join('\n')
    }
    return null
  }

  async invokeProject(projectId: string, task: string): Promise<unknown> {
    const profile = this.projects.get(projectId)
    if (!profile) throw new Error('Unknown project: ' + projectId)
    const agentOptions = this.readDefaultModel()
    const sessionId = mintSessionId()
    const setup = async (agentCtx: Context) => {
      await this.ctx.agentPresets.mount(agentCtx, profile.presetId)
    }
    const handle = await this.ctx.agentLoop.createAgent(this.ctx, {
      sessionId: sessionId as never,
      ...(agentOptions.provider || agentOptions.model ? { agentOptions } : {}),
      meta: { cwd: profile.workspacePath, agentPreset: profile.presetId },
      setup,
    })
    try {
      await this.ctx.workspaceRegistry.get(profile.workspaceId as never)?.attachSession(sessionId as never)
    } catch { /* grouping is non-fatal */ }
    const baseline = handle.agent.session.seq
    handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: task }], source: { kind: 'user' } }))
    await handle.agent.whenIdle()
    return { projectId, sessionId, result: this.latestAssistantText(handle.agent.session.events as never, baseline) }
  }

  recordTask(input: { request: string; summary: string; projectId?: string; conversationKey?: string; outcome?: string; artifacts?: string[] }): unknown {
    let projectId = input.projectId
    let sessionId: string | undefined
    if (input.conversationKey) {
      const f = this.focuses.get(input.conversationKey)
      if (f) { projectId = projectId ?? f.projectId; sessionId = f.sessionId }
    }
    if (!projectId) throw new Error('projectId required (or conversationKey with active focus)')
    const task = {
      taskId: `task_${this.seq.task++}`,
      projectId,
      sessionId: sessionId ?? '',
      request: input.request,
      summary: input.summary,
      outcome: input.outcome ?? 'accepted',
      artifacts: [...(input.artifacts ?? [])],
      createdAt: this.now(),
    }
    this.tasks.set(task.taskId, task)
    this.dirty = true
    return task
  }

  listTasks(projectId?: string): unknown[] {
    const all = [...this.tasks.values()]
    return projectId ? all.filter((t) => (t as { projectId: string }).projectId === projectId) : all
  }

  async publishArtifact(input: { ownerWorkspaceId: string; path: string; taskId?: string }): Promise<unknown> {
    const id = `art_${this.seq.art++}`
    const rec: Record<string, unknown> = { artifactId: id, ownerWorkspaceId: input.ownerWorkspaceId, path: input.path, createdAt: this.now() }
    if (input.taskId) rec.taskId = input.taskId
    this.artifacts.set(id, rec)
    if (this.unit) await this.unit.putRecord('artifacts', id, rec)
    const ref: Record<string, unknown> = { id, ownerWorkspaceId: input.ownerWorkspaceId, path: input.path }
    if (input.taskId) ref.taskId = input.taskId
    ref.uri = toUri(ref as never)
    return ref
  }

  resolveArtifact(refOrUri: string): unknown {
    const id = refOrUri.startsWith('art://') ? parseUri(refOrUri) : undefined
    if (id) {
      for (const a of this.artifacts.values()) {
        const r = a as Record<string, unknown>
        if (r.ownerWorkspaceId === (id as { ownerWorkspaceId: string }).ownerWorkspaceId && r.path === (id as { path: string }).path) {
          return { ...r, uri: toUri(r as never) }
        }
      }
      return null
    }
    const a = this.artifacts.get(refOrUri) as Record<string, unknown> | undefined
    return a ? { ...a, uri: toUri(a as never) } : null
  }

  suggestProjects(opts: { minTasks?: number; suggestedName?: string } = {}): unknown[] {
    const assistantTasks = [...this.tasks.values()].filter((t) => (t as { projectId: string }).projectId === this.assistantProjectId) as never[]
    if (opts.suggestedName) {
      const c = suggestCandidate(assistantTasks, opts as never)
      return c ? [c] : []
    }
    return detectCandidates(assistantTasks, opts as never)
  }
}

// ── tool schema helper ──
function jsonTool(def: Omit<ToolDefinition, 'output' | 'execute'> & { execute(args: any, exec: any): Promise<unknown> }): ToolDefinition {
  return {
    ...def,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args: unknown, value: unknown): ContentBlock[] {
        let text: string
        if (value === undefined || value === null) text = String(value)
        else if (typeof value === 'string') text = value
        else text = JSON.stringify(value, null, 2)
        return [{ type: 'text', text }]
      },
    },
    async execute(args: unknown, exec: unknown): Promise<unknown> {
      try { return await def.execute(args, exec) }
      catch (e) { return { error: (e as Error)?.message ?? String(e) } }
    },
  }
}

function strProp(description: string): { type: 'string'; description: string } {
  return { type: 'string', description }
}

export default function apply(ctx: Context, config: RouterConfig = {}): void {
  let unit: { putRecord(t: string, k: string, v: unknown): Promise<void>; deleteRecord(t: string, k: string): Promise<void>; close(): Promise<void> } | null = null
  let state: { projects: Record<string, StoredProject>; focuses: Record<string, FocusRecord>; artifacts: Record<string, unknown> } = { projects: {}, focuses: {}, artifacts: {} }

  const bootstrap = async (): Promise<void> => {
    // Open a durable kv unit for projects + focuses (raw kv, no zod needed).
    try {
      const names = ctx.storage.backend.names()
      const backend = names.length ? ctx.storage.backend.get(names[0]) : null
      if (backend?.kv) {
        const opened = await backend.kv.open({ name: 'workspace_router', version: 1, tables: ['projects', 'focuses', 'artifacts'], hasGlobal: false })
        unit = opened
        ctx.effect(() => () => { void opened.close().catch(() => {}) })
        const snap = await opened.loadAll()
        state = {
          projects: (snap.tables.projects ?? {}) as Record<string, StoredProject>,
          focuses: (snap.tables.focuses ?? {}) as Record<string, FocusRecord>,
          artifacts: (snap.tables.artifacts ?? {}) as Record<string, unknown>,
        }
      }
    } catch (e) {
      ctx.logger('dsh-workspace-router').warn(`kv open failed, memory fallback: ${(e as Error)?.message ?? e}`)
    }

    const system = new RouterSystem(ctx, unit, state, config)
    ctx.effect(() => ctx.provide('workspaceRouter', system))
    // 自动纳管：启动时即纳入全部已存在 Workspace，创建即使用。
    void system.refresh().catch((e: unknown) => {
      ctx.logger('dsh-workspace-router').warn(`initial workspace adoption failed: ${(e as Error)?.message ?? e}`)
    })

    ctx.tools.register(jsonTool({
      name: 'project_register',
      description: 'Attach explicit routing info (aliases, routing seed, preset) to a REAL workspace — OPTIONAL, workspaces auto-adopt on creation; also re-tracks a removed workspace.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', description: 'Stable project id, e.g. "article".' },
          workspacePath: { type: 'string', description: 'Existing directory to own (workspaceRegistry.create).' },
          workspaceId: { type: 'string', description: 'Existing workspace id to reference.' },
          presetId: { type: 'string', description: 'Agent preset id; defaults to "standard".' },
          aliases: { type: 'array', items: { type: 'string' }, description: 'Explicit names that route here.' },
          routingSeed: { type: 'array', items: { type: 'string' }, description: 'Initial capability terms.' },
          title: { type: 'string', description: 'Optional display title override.' },
        },
        required: ['id'],
      },
      async execute(args: any) { return system.registerProject(args) },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_remove',
      description: 'Remove a routing profile. Without deleteWorkspace the workspace stays registered but is tombstoned (not re-adopted); with deleteWorkspace the workspace registration is deleted too.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'The project id to remove.' },
          deleteWorkspace: { type: 'boolean', description: 'Also delete the workspace registration via workspaceRegistry (default false).' },
        },
        required: ['projectId'],
      },
      async execute(args: any) { return { removed: await system.removeProject(args.projectId, !!args.deleteWorkspace) } },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_list',
      description: 'List routing profiles (workspaces auto-adopt from the DSH workspace registry; status: active | archived | inactive, plus bootstrap terms and identity).',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { projectId: strProp('Optional project id to filter.') },
      },
      async execute(args: any) {
        const all = system.listProjects()
        return { projects: args.projectId ? all.filter((p) => p.id === args.projectId) : all }
      },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_update',
      description: 'Explicitly manage a routing profile: replace aliases, routing seed, preset, or display title (aliases/seed define a workspace\'s prior capability; real tasks define its actual capability).',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          projectId: strProp('The project id to update.'),
          aliases: { type: 'array', items: { type: 'string' }, description: 'Replace aliases (common names that route here).' },
          routingSeed: { type: 'array', items: { type: 'string' }, description: 'Replace routing seed (responsibility keywords).' },
          presetId: strProp('Replace the agent preset.'),
          title: strProp('Replace the display title.'),
        },
        required: ['projectId'],
      },
      async execute(args: any) { return { project: (await system.updateProject(args.projectId, args)) ?? null } },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_archive',
      description: 'Archive a routing profile: the workspace (sessions, tasks, files) is preserved, but it exits automatic routing until restored.',
      parameters: { type: 'object', additionalProperties: false, properties: { projectId: strProp('The project id to archive.') }, required: ['projectId'] },
      async execute(args: any) { return { archived: await system.archiveProject(args.projectId) } },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_restore',
      description: 'Restore an archived routing profile back into automatic routing.',
      parameters: { type: 'object', additionalProperties: false, properties: { projectId: strProp('The project id to restore.') }, required: ['projectId'] },
      async execute(args: any) { return { restored: await system.restoreProject(args.projectId) } },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_route',
      description: 'Route a message to a Project (explicit alias -> fingerprint -> assistant; archived/inactive profiles never match).',
      parameters: { type: 'object', additionalProperties: false, properties: { message: strProp('The message to route.') }, required: ['message'] },
      async execute(args: any) { return system.route(args.message) },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_open',
      description: 'Open a Project: bind a conversation to a project session (mints a stable session id, sets focus). The channel adapter creates the agent on delivery.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { projectId: strProp('The project id to open.'), conversationKey: strProp('External conversation key, e.g. "wechat:user-123".') },
        required: ['projectId'],
      },
      async execute(args: any) {
        const o = await system.open(args.projectId, args.conversationKey)
        return { projectId: o.projectId, sessionId: o.sessionId, workspaceId: o.workspaceId }
      },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_release',
      description: "Release a conversation's focus back to the assistant (release_to_assistant).",
      parameters: { type: 'object', additionalProperties: false, properties: { conversationKey: strProp('The conversation key to release.') }, required: ['conversationKey'] },
      async execute(args: any) { return { released: system.release(args.conversationKey) } },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_focus',
      description: 'Read one focus, or list all.',
      parameters: { type: 'object', additionalProperties: false, properties: { conversationKey: strProp('Omit to list all focuses.') } },
      async execute(args: any) { return args.conversationKey ? { focus: system.getFocus(args.conversationKey) ?? null } : { focuses: system.listFocuses() } },
    }))

    ctx.tools.register(jsonTool({
      name: 'task_record',
      description: 'Record a completed task (feeds the routing fingerprint and formation).',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          request: strProp('The original user request.'),
          summary: strProp('What was done.'),
          projectId: strProp('Omit to resolve from an active focus via conversationKey.'),
          conversationKey: strProp('Resolve projectId from this focus.'),
          outcome: strProp('accepted | rejected | pending'),
          artifacts: { type: 'array', items: { type: 'string' }, description: 'Artifact ids or art:// URIs.' },
        },
        required: ['request', 'summary'],
      },
      async execute(args: any) { return system.recordTask(args) },
    }))

    ctx.tools.register(jsonTool({
      name: 'task_list',
      description: 'List recorded tasks, optionally scoped to a project.',
      parameters: { type: 'object', additionalProperties: false, properties: { projectId: strProp('Omit to list all tasks.') } },
      async execute(args: any) { return { tasks: system.listTasks(args.projectId) } },
    }))

    ctx.tools.register(jsonTool({
      name: 'task_query',
      description: 'Search task history by keywords.',
      parameters: { type: 'object', additionalProperties: false, properties: { query: strProp('Keywords to search for.') }, required: ['query'] },
      async execute(args: any) {
        const terms = new Set(tokenize(args.query))
        const scored = system.listTasks().map((t) => {
          const task = t as { request: string; summary: string }
          const dt = new Set(tokenize(task.request).concat(tokenize(task.summary)))
          let s = 0
          for (const term of terms) if (dt.has(term)) s++
          return { task: t, score: s }
        }).filter((e) => e.score > 0).sort((a, b) => b.score - a.score).map((e) => e.task)
        return { tasks: scored.slice(0, 20) }
      },
    }))

    ctx.tools.register(jsonTool({
      name: 'artifact_publish',
      description: 'Publish an artifact reference owned by a workspace.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          ownerWorkspaceId: strProp('Owning workspace id.'),
          path: strProp('Artifact path within the workspace.'),
          taskId: strProp('Optional owning task id.'),
        },
        required: ['ownerWorkspaceId', 'path'],
      },
      async execute(args: any) { return system.publishArtifact(args) },
    }))

    ctx.tools.register(jsonTool({
      name: 'artifact_resolve',
      description: 'Resolve an artifact by id or art:// URI.',
      parameters: { type: 'object', additionalProperties: false, properties: { ref: strProp('Artifact id or art:// URI.') }, required: ['ref'] },
      async execute(args: any) { return { artifact: system.resolveArtifact(args.ref) } },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_suggest',
      description: 'Discover candidate projects from unassigned (assistant) tasks — the incubation path for new workspaces.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: { minTasks: { type: 'number', description: 'Minimum cluster size (default 3).' }, suggestedName: strProp('Force a single candidate with this name.') },
      },
      async execute(args: any) { return { candidates: system.suggestProjects(args) } },
    }))

    ctx.tools.register(jsonTool({
      name: 'project_invoke',
      description: 'Invoke another Project to complete a subtask in the background (spawns a worker agent in that project and returns its result).',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'The project to invoke (e.g. "image").' },
          task: { type: 'string', description: 'The task to hand to the invoked project.' },
        },
        required: ['projectId', 'task'],
      },
      async execute(args: any) { return system.invokeProject(args.projectId, args.task) },
    }))
  }

  void bootstrap()
}

// Cordis reads plugin metadata (`inject`, `Config`) as static properties on
// the entrypoint function for function-form plugins.
Object.assign(apply, { inject, Config })

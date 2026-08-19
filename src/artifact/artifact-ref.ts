import type { ProjectStore } from '../storage/store.js'
import type { ArtifactRecord, ArtifactRef } from '../types.js'
import type { Clock, IdGenerator } from '../util/ids.js'
import { isoClock, randomId } from '../util/ids.js'

export interface PublishInput {
  ownerWorkspaceId: string
  path: string
  taskId?: string
  artifactId?: string
}

function toRef(record: ArtifactRecord): ArtifactRef {
  const ref: ArtifactRef = {
    id: record.artifactId,
    ownerWorkspaceId: record.ownerWorkspaceId,
    path: record.path,
  }
  if (record.taskId) ref.taskId = record.taskId
  return ref
}

/**
 * Renders an artifact reference with an explicit type segment:
 *
 * - task artifact:  `art://<workspace>/t/<taskId>/<path>`
 * - file artifact:  `art://<workspace>/f/<path>`
 */
export function toUri(ref: ArtifactRef): string {
  if (ref.taskId) return `art://${ref.ownerWorkspaceId}/t/${ref.taskId}/${ref.path}`
  return `art://${ref.ownerWorkspaceId}/f/${ref.path}`
}

export interface ParsedUri {
  ownerWorkspaceId: string
  kind: 'task' | 'file'
  path: string
  /** Present only when `kind === 'task'`. */
  taskId?: string
}

/**
 * Parses an `art://` URI. The second segment is an explicit kind marker, so
 * there is no ambiguity between a task id and a path component:
 *
 * - `art://ws/t/<taskId>/<path...>` -> `{ ownerWorkspaceId: 'ws', kind: 'task', taskId, path }`
 * - `art://ws/f/<path...>`         -> `{ ownerWorkspaceId: 'ws', kind: 'file', path }`
 */
export function parseUri(uri: string): ParsedUri | undefined {
  const prefix = 'art://'
  if (!uri.startsWith(prefix)) return undefined
  const segments = uri.slice(prefix.length).split('/')
  if (segments.length < 2) return undefined

  const ownerWorkspaceId = segments[0]
  const kind = segments[1]
  if (!ownerWorkspaceId) return undefined

  if (kind === 't') {
    if (segments.length < 3 || !segments[2]) return undefined
    return {
      ownerWorkspaceId,
      kind: 'task',
      taskId: segments[2],
      path: segments.slice(3).join('/'),
    }
  }
  if (kind === 'f') {
    return {
      ownerWorkspaceId,
      kind: 'file',
      path: segments.slice(2).join('/'),
    }
  }
  return undefined
}

/** Publishes and resolves explicit cross-project artifact references. */
export class ArtifactRegistry {
  constructor(
    private readonly store: ProjectStore,
    private readonly generateId: IdGenerator = randomId('art'),
    private readonly now: Clock = isoClock,
  ) {}

  async publish(input: PublishInput): Promise<ArtifactRef> {
    const record: ArtifactRecord = {
      artifactId: input.artifactId ?? this.generateId(),
      ownerWorkspaceId: input.ownerWorkspaceId,
      path: input.path,
      createdAt: this.now(),
    }
    if (input.taskId) record.taskId = input.taskId
    await this.store.addArtifact(record)
    return toRef(record)
  }

  /** Resolves by id, by {@link ArtifactRef}, or by an `art://` URI. */
  async resolve(refOrIdOrUri: ArtifactRef | string): Promise<ArtifactRef | undefined> {
    if (typeof refOrIdOrUri === 'string' && refOrIdOrUri.startsWith('art://')) {
      const parsed = parseUri(refOrIdOrUri)
      if (!parsed) return undefined
      const artifacts = await this.store.listArtifacts()
      const found = artifacts.find(
        (a) =>
          a.ownerWorkspaceId === parsed.ownerWorkspaceId &&
          a.path === parsed.path &&
          (parsed.kind === 'file' ? a.taskId === undefined : a.taskId === parsed.taskId),
      )
      return found ? toRef(found) : undefined
    }

    const id = typeof refOrIdOrUri === 'string' ? refOrIdOrUri : refOrIdOrUri.id
    const record = await this.store.getArtifact(id)
    return record ? toRef(record) : undefined
  }

  async list(): Promise<ArtifactRef[]> {
    const artifacts = await this.store.listArtifacts()
    return artifacts.map(toRef)
  }
}

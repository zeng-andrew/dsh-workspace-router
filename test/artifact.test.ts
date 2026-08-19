import { describe, expect, it } from 'vitest'
import { MemoryProjectStore } from '../src/storage/memory-store.js'
import { ArtifactRegistry, parseUri, toUri } from '../src/artifact/artifact-ref.js'

describe('ArtifactRegistry', () => {
  it('publishes and resolves by id', async () => {
    const registry = new ArtifactRegistry(new MemoryProjectStore(), () => 'art_1')
    const ref = await registry.publish({
      ownerWorkspaceId: 'article',
      path: 'brief',
      taskId: 'task123',
    })
    expect(ref.id).toBe('art_1')

    const resolved = await registry.resolve(ref.id)
    expect(resolved).toEqual(ref)
  })

  it('resolves by an art:// task uri', async () => {
    const registry = new ArtifactRegistry(new MemoryProjectStore())
    const ref = await registry.publish({
      ownerWorkspaceId: 'article',
      path: 'cover',
      taskId: 'task456',
    })

    const resolved = await registry.resolve('art://article/t/task456/cover')
    expect(resolved?.id).toBe(ref.id)
  })

  it('resolves by an art:// file uri', async () => {
    const registry = new ArtifactRegistry(new MemoryProjectStore())
    const ref = await registry.publish({ ownerWorkspaceId: 'image', path: 'templates/header.md' })

    const resolved = await registry.resolve('art://image/f/templates/header.md')
    expect(resolved?.id).toBe(ref.id)
  })
})

describe('parseUri / toUri', () => {
  it('round-trips a task artifact uri', () => {
    const ref = { id: 'art_1', ownerWorkspaceId: 'article', path: 'brief', taskId: 'task123' }
    expect(toUri(ref)).toBe('art://article/t/task123/brief')
    expect(parseUri('art://article/t/task123/brief')).toEqual({
      ownerWorkspaceId: 'article',
      kind: 'task',
      taskId: 'task123',
      path: 'brief',
    })
  })

  it('round-trips a file artifact uri with a nested path', () => {
    const ref = { id: 'art_2', ownerWorkspaceId: 'image', path: 'templates/header.md' }
    expect(toUri(ref)).toBe('art://image/f/templates/header.md')
    expect(parseUri('art://image/f/templates/header.md')).toEqual({
      ownerWorkspaceId: 'image',
      kind: 'file',
      path: 'templates/header.md',
    })
  })

  it('rejects an ambiguous or malformed uri', () => {
    expect(parseUri('art://article/task456/cover')).toBeUndefined()
    expect(parseUri('art://article/t')).toBeUndefined()
    expect(parseUri('art://')).toBeUndefined()
  })
})

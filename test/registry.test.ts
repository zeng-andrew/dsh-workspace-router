import { describe, expect, it } from 'vitest'
import { MemoryProjectStore } from '../src/storage/memory-store.js'
import { ProjectRegistry } from '../src/project/registry.js'
import type { ProjectProfile } from '../src/types.js'

const loom: ProjectProfile = {
  id: 'loom',
  workspaceId: 'ws_loom',
  presetId: 'loom',
  aliases: ['LOOM', '测试框架'],
  routingSeed: ['串口', 'GPIB'],
}

describe('ProjectRegistry', () => {
  it('registers and lists projects', async () => {
    const registry = new ProjectRegistry(new MemoryProjectStore())
    await registry.register(loom)
    const list = await registry.list()
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe('loom')
  })

  it('returns undefined for an unknown project', async () => {
    const registry = new ProjectRegistry(new MemoryProjectStore())
    expect(await registry.get('nope')).toBeUndefined()
  })

  it('removes projects and reports existence', async () => {
    const registry = new ProjectRegistry(new MemoryProjectStore())
    await registry.register(loom)
    expect(await registry.exists('loom')).toBe(true)
    expect(await registry.remove('loom')).toBe(true)
    expect(await registry.remove('loom')).toBe(false)
    expect(await registry.exists('loom')).toBe(false)
  })
})

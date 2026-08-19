import { describe, expect, it } from 'vitest'
import { MemoryProjectStore } from '../src/storage/memory-store.js'
import { ConversationFocusManager } from '../src/focus/conversation-focus.js'

describe('ConversationFocusManager', () => {
  it('sets, gets, and releases focus', async () => {
    const manager = new ConversationFocusManager(
      new MemoryProjectStore(),
      () => '2024-01-01T00:00:00.000Z',
    )

    await manager.set('wechat:user-123', 'article', 'session-42')
    const focus = await manager.get('wechat:user-123')
    expect(focus).toMatchObject({
      conversationKey: 'wechat:user-123',
      projectId: 'article',
      sessionId: 'session-42',
    })
    expect(focus?.updatedAt).toBe('2024-01-01T00:00:00.000Z')

    expect(await manager.release('wechat:user-123')).toBe(true)
    expect(await manager.get('wechat:user-123')).toBeUndefined()
    expect(await manager.release('wechat:user-123')).toBe(false)
  })
})

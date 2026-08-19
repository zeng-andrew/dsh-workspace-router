import type { ProjectStore } from '../storage/store.js'
import type { ConversationFocus } from '../types.js'
import type { Clock } from '../util/ids.js'
import { isoClock } from '../util/ids.js'

/**
 * Tracks which project session an external conversation is currently bound to.
 * Once bound, subsequent messages flow directly to that session.
 */
export class ConversationFocusManager {
  constructor(
    private readonly store: ProjectStore,
    private readonly now: Clock = isoClock,
  ) {}

  async get(conversationKey: string): Promise<ConversationFocus | undefined> {
    return this.store.getFocus(conversationKey)
  }

  async set(conversationKey: string, projectId: string, sessionId: string): Promise<ConversationFocus> {
    const focus: ConversationFocus = {
      conversationKey,
      projectId,
      sessionId,
      updatedAt: this.now(),
    }
    await this.store.setFocus(focus)
    return focus
  }

  /** Returns true if a focus was actually released. */
  async release(conversationKey: string): Promise<boolean> {
    const existed = (await this.store.getFocus(conversationKey)) !== undefined
    if (existed) await this.store.deleteFocus(conversationKey)
    return existed
  }

  async list(): Promise<ConversationFocus[]> {
    return this.store.listFocuses()
  }
}

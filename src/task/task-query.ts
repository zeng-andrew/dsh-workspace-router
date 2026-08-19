import { tokenize } from '../routing/tokenizer.js'
import type { ProjectStore } from '../storage/store.js'
import type { TaskRecord } from '../types.js'

export interface TaskSearchOptions {
  limit?: number
}

/** Keyword search and history views over the task index. */
export class TaskQuery {
  constructor(private readonly store: ProjectStore) {}

  /** Ranks tasks by token overlap with the query (request + summary). */
  async search(query: string, options: TaskSearchOptions = {}): Promise<TaskRecord[]> {
    const limit = options.limit ?? 20
    const terms = new Set(tokenize(query))
    const tasks = await this.store.listTasks()

    return tasks
      .map((task) => {
        const documentTerms = new Set([...tokenize(task.request), ...tokenize(task.summary)])
        let score = 0
        for (const term of terms) {
          if (documentTerms.has(term)) score += 1
        }
        return { task, score }
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || b.task.createdAt.localeCompare(a.task.createdAt))
      .slice(0, limit)
      .map((entry) => entry.task)
  }

  async listByProject(projectId: string): Promise<TaskRecord[]> {
    return this.store.listTasks(projectId)
  }

  /** Most recent tasks, optionally scoped to one project. */
  async recent(projectId?: string, limit = 20): Promise<TaskRecord[]> {
    const tasks = await this.store.listTasks(projectId)
    return tasks
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
  }
}

import type { ProjectStore } from '../storage/store.js'
import type { TaskOutcome, TaskRecord } from '../types.js'
import type { Clock, IdGenerator } from '../util/ids.js'
import { isoClock, randomId } from '../util/ids.js'

export interface RecordTaskInput {
  projectId: string
  sessionId?: string
  request: string
  summary: string
  outcome?: TaskOutcome
  artifacts?: string[]
  taskId?: string
  createdAt?: string
}

/** Records completed work and provides a project-level task history. */
export class TaskIndex {
  constructor(
    private readonly store: ProjectStore,
    private readonly generateId: IdGenerator = randomId('task'),
    private readonly now: Clock = isoClock,
  ) {}

  async record(input: RecordTaskInput): Promise<TaskRecord> {
    const record: TaskRecord = {
      taskId: input.taskId ?? this.generateId(),
      projectId: input.projectId,
      sessionId: input.sessionId ?? '',
      request: input.request,
      summary: input.summary,
      outcome: input.outcome ?? 'accepted',
      artifacts: input.artifacts ?? [],
      createdAt: input.createdAt ?? this.now(),
    }
    await this.store.addTask(record)
    return record
  }

  async get(taskId: string): Promise<TaskRecord | undefined> {
    return this.store.getTask(taskId)
  }

  async list(projectId?: string): Promise<TaskRecord[]> {
    return this.store.listTasks(projectId)
  }
}

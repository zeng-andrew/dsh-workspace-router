import type { ProjectStore } from './store.js'
import type {
  ArtifactRecord,
  ConversationFocus,
  ProjectProfile,
  TaskRecord,
} from '../types.js'

function cloneProject(p: ProjectProfile): ProjectProfile {
  return { ...p, aliases: [...p.aliases], routingSeed: [...p.routingSeed] }
}

function cloneTask(t: TaskRecord): TaskRecord {
  return { ...t, artifacts: [...t.artifacts] }
}

function cloneArtifact(a: ArtifactRecord): ArtifactRecord {
  return { ...a }
}

function cloneFocus(f: ConversationFocus): ConversationFocus {
  return { ...f }
}

/** In-memory implementation of {@link ProjectStore}. */
export class MemoryProjectStore implements ProjectStore {
  private readonly projects = new Map<string, ProjectProfile>()
  private readonly focuses = new Map<string, ConversationFocus>()
  private readonly tasks = new Map<string, TaskRecord>()
  private readonly artifacts = new Map<string, ArtifactRecord>()

  async listProjects(): Promise<ProjectProfile[]> {
    return [...this.projects.values()].map(cloneProject)
  }

  async getProject(id: string): Promise<ProjectProfile | undefined> {
    const project = this.projects.get(id)
    return project ? cloneProject(project) : undefined
  }

  async upsertProject(profile: ProjectProfile): Promise<void> {
    this.projects.set(profile.id, cloneProject(profile))
  }

  async deleteProject(id: string): Promise<void> {
    this.projects.delete(id)
  }

  async getFocus(conversationKey: string): Promise<ConversationFocus | undefined> {
    const focus = this.focuses.get(conversationKey)
    return focus ? cloneFocus(focus) : undefined
  }

  async setFocus(focus: ConversationFocus): Promise<void> {
    this.focuses.set(focus.conversationKey, cloneFocus(focus))
  }

  async deleteFocus(conversationKey: string): Promise<void> {
    this.focuses.delete(conversationKey)
  }

  async listFocuses(): Promise<ConversationFocus[]> {
    return [...this.focuses.values()].map(cloneFocus)
  }

  async addTask(record: TaskRecord): Promise<void> {
    this.tasks.set(record.taskId, cloneTask(record))
  }

  async getTask(taskId: string): Promise<TaskRecord | undefined> {
    const task = this.tasks.get(taskId)
    return task ? cloneTask(task) : undefined
  }

  async listTasks(projectId?: string): Promise<TaskRecord[]> {
    const all = [...this.tasks.values()]
    const filtered = projectId === undefined ? all : all.filter((t) => t.projectId === projectId)
    return filtered.map(cloneTask)
  }

  async addArtifact(record: ArtifactRecord): Promise<void> {
    this.artifacts.set(record.artifactId, cloneArtifact(record))
  }

  async getArtifact(artifactId: string): Promise<ArtifactRecord | undefined> {
    const artifact = this.artifacts.get(artifactId)
    return artifact ? cloneArtifact(artifact) : undefined
  }

  async listArtifacts(): Promise<ArtifactRecord[]> {
    return [...this.artifacts.values()].map(cloneArtifact)
  }
}

import type {
  ArtifactRecord,
  ConversationFocus,
  ProjectProfile,
  TaskRecord,
} from '../types.js'

/**
 * Persistence boundary for the project domain. The core modules are storage
 * agnostic: implement this interface (or use {@link MemoryProjectStore}) to
 * back the system with a real database or the DSH workspace store later.
 */
export interface ProjectStore {
  // projects
  listProjects(): Promise<ProjectProfile[]>
  getProject(id: string): Promise<ProjectProfile | undefined>
  upsertProject(profile: ProjectProfile): Promise<void>
  deleteProject(id: string): Promise<void>

  // conversation focus
  getFocus(conversationKey: string): Promise<ConversationFocus | undefined>
  setFocus(focus: ConversationFocus): Promise<void>
  deleteFocus(conversationKey: string): Promise<void>
  listFocuses(): Promise<ConversationFocus[]>

  // tasks
  addTask(record: TaskRecord): Promise<void>
  getTask(taskId: string): Promise<TaskRecord | undefined>
  listTasks(projectId?: string): Promise<TaskRecord[]>

  // artifacts
  addArtifact(record: ArtifactRecord): Promise<void>
  getArtifact(artifactId: string): Promise<ArtifactRecord | undefined>
  listArtifacts(): Promise<ArtifactRecord[]>
}

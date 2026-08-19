import type { ProjectStore } from '../storage/store.js'
import type { ProjectProfile } from '../types.js'

/** Project registration and discovery, backed by a {@link ProjectStore}. */
export class ProjectRegistry {
  constructor(private readonly store: ProjectStore) {}

  async list(): Promise<ProjectProfile[]> {
    return this.store.listProjects()
  }

  async get(id: string): Promise<ProjectProfile | undefined> {
    return this.store.getProject(id)
  }

  async exists(id: string): Promise<boolean> {
    return (await this.store.getProject(id)) !== undefined
  }

  async register(profile: ProjectProfile): Promise<ProjectProfile> {
    await this.store.upsertProject(profile)
    return profile
  }

  /** Returns true if a project was removed. */
  async remove(id: string): Promise<boolean> {
    const existed = await this.exists(id)
    if (existed) await this.store.deleteProject(id)
    return existed
  }
}

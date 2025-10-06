import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { projectConfigSchema } from './schemas.js';
import type { ProjectConfig } from '../types.js';

export interface ProjectRegistryOptions {
  configPath?: string;
}

export class ProjectRegistry extends EventEmitter {
  private readonly projects = new Map<string, ProjectConfig>();
  private readonly options: ProjectRegistryOptions;

  constructor(options: ProjectRegistryOptions = {}) {
    super();
    this.options = options;
  }

  async bootstrap(): Promise<void> {
    if (!this.options.configPath) return;
    try {
      const filePath = path.resolve(process.cwd(), this.options.configPath);
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      items.forEach((item) => {
        const project = projectConfigSchema.parse(item);
        this.projects.set(project.id, {
          ...project,
          maxIterations: project.maxIterations ?? 3
        });
      });
    } catch (error) {
      console.warn('[ProjectRegistry] Skipping config load:', (error as Error).message);
    }
  }

  upsert(config: ProjectConfig): ProjectConfig {
    const parsed = projectConfigSchema.parse(config);
    const normalized: ProjectConfig = {
      ...parsed,
      maxIterations: parsed.maxIterations ?? 3
    };
    this.projects.set(normalized.id, normalized);
    this.emit('updated', normalized);
    return normalized;
  }

  list(): ProjectConfig[] {
    return Array.from(this.projects.values());
  }

  get(projectId: string): ProjectConfig | undefined {
    return this.projects.get(projectId);
  }

  ensure(projectId: string): ProjectConfig {
    const project = this.get(projectId);
    if (!project) {
      throw new Error(`Unknown project: ${projectId}`);
    }
    return project;
  }
}

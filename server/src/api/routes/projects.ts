import { Router } from 'express';
import type { ProjectRegistry } from '../../config/project-registry.js';
import { projectConfigSchema } from '../../config/schemas.js';

export interface ProjectsRouterOptions {
  projects: ProjectRegistry;
}

export function createProjectsRouter(options: ProjectsRouterOptions): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json(options.projects.list());
  });

  router.post('/', (req, res, next) => {
    try {
      const parsed = projectConfigSchema.parse(req.body);
      const project = options.projects.upsert(parsed);
      res.status(201).json(project);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id', (req, res) => {
    const project = options.projects.get(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json(project);
  });

  return router;
}

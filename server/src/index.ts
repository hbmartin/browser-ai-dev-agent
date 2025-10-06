import express from 'express';
import cors from 'cors';
import pino from 'pino';
import { loadEnv } from './utils/env.js';
import { ProjectRegistry } from './config/project-registry.js';
import { RunStore } from './storage/run-store.js';
import { Orchestrator } from './orchestrator/orchestrator.js';
import { createRunsRouter } from './api/routes/runs.js';
import { createProjectsRouter } from './api/routes/projects.js';
import { createAuthMiddleware } from './api/middleware/auth.js';
import { errorHandler } from './api/middleware/error-handler.js';

async function bootstrap() {
  const env = loadEnv();
  const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });

  const projects = new ProjectRegistry({ configPath: env.projectConfigPath });
  await projects.bootstrap();

  const runs = new RunStore({ dbPath: env.dbPath });
  const orchestrator = new Orchestrator({
    projectRegistry: projects,
    runStore: runs,
    logger: (message) => logger.info(message),
    claudeCommand: env.claudeCommand
  });

  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cors({
    origin: env.corsOrigins ?? true,
    credentials: true
  }));

  const auth = createAuthMiddleware(env.authToken);

  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/v1', auth);
  app.use('/v1/projects', createProjectsRouter({ projects }));
  app.use('/v1/runs', createRunsRouter({ orchestrator, runStore: runs }));

  app.use(errorHandler);

  app.listen(env.port, () => {
    logger.info(`Update This server listening on port ${env.port}`);
  });
}

bootstrap().catch((error) => {
  console.error('Bootstrap failed', error);
  process.exit(1);
});

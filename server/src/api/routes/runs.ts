import { Router } from 'express';
import type { Orchestrator } from '../../orchestrator/orchestrator.js';
import type { RunRecord } from '../../types.js';
import type { RunStore, RunUpdateEvent } from '../../storage/run-store.js';

export interface RunsRouterOptions {
  orchestrator: Orchestrator;
  runStore: RunStore;
}

export function createRunsRouter(options: RunsRouterOptions): Router {
  const router = Router();

  router.post('/', async (req, res, next) => {
    try {
      const run = await options.orchestrator.createRun(req.body);
      res.status(201).json({
        id: run.id,
        status: run.status,
        prompt: run.prompt,
        streamUrl: `/v1/runs/${run.id}/events`,
        createdAt: run.createdAt
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/', (_req, res) => {
    const runs = options.runStore.list();
    res.json(runs.map(selectPublicFields));
  });

  router.get('/:id', (req, res) => {
    const run = options.runStore.get(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    res.json(selectPublicFields(run));
  });

  router.get('/:id/events', (req, res) => {
    const runId = req.params.id;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    const send = () => {
      const run = options.runStore.get(runId);
      if (!run) return;
      res.write(`event: update\n`);
      res.write(`data: ${JSON.stringify(selectPublicFields(run))}\n\n`);
    };

    send();

    const listener = ({ run }: RunUpdateEvent) => {
      if (run.id !== runId) return;
      send();
    };

    options.runStore.on('updated', listener);

    const pingInterval = setInterval(() => {
      res.write('event: ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(pingInterval);
      options.runStore.off('updated', listener);
      res.end();
    });
  });

  return router;
}

function selectPublicFields(run: RunRecord) {
  return {
    id: run.id,
    projectId: run.projectId,
    status: run.status,
    prompt: run.prompt,
    iteration: run.iteration,
    maxIterations: run.maxIterations,
    summary: run.summary,
    failureReason: run.failureReason,
    buildLogTail: run.buildLogTail,
    consoleHighlights: run.consoleHighlights,
    patches: run.patches,
    artifacts: run.artifacts,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    iterations: run.iterations
  };
}

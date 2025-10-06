import { randomUUID } from 'node:crypto';
import { ProjectRegistry } from '../config/project-registry.js';
import { createRunSchema } from '../config/schemas.js';
import { RunStore } from '../storage/run-store.js';
import { ProjectQueue } from './project-queue.js';
import { BuildController } from '../services/build-controller.js';
import { AgentRunner } from '../services/agent-runner.js';
import { applyPatches, getWorkingDiff } from '../services/patch-applier.js';
import type { CreateRunInput, RunRecord } from '../types.js';

export interface OrchestratorOptions {
  projectRegistry: ProjectRegistry;
  runStore: RunStore;
  logger?: (message: string) => void;
  claudeCommand?: string;
}

export class Orchestrator {
  private readonly projectRegistry: ProjectRegistry;
  private readonly runStore: RunStore;
  private readonly logger: (message: string) => void;
  private readonly queues = new Map<string, ProjectQueue>();
  private readonly buildControllers = new Map<string, BuildController>();
  private readonly claudeCommand?: string;

  constructor(options: OrchestratorOptions) {
    this.projectRegistry = options.projectRegistry;
    this.runStore = options.runStore;
    this.logger = options.logger ?? ((msg) => console.log(msg));
    this.claudeCommand = options.claudeCommand;
  }

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    const payload = createRunSchema.parse(input);
    let project;
    try {
      project = this.projectRegistry.ensure(payload.projectId);
    } catch (error) {
      const err = new Error((error as Error).message);
      (err as any).status = 404;
      throw err;
    }

    const run = this.runStore.create({
      id: payload.requestId || randomUUID(),
      projectId: project.id,
      prompt: payload.prompt,
      elementContext: payload.elementContext,
      consoleLogs: (payload.consoleLogs ?? []).map((entry) => ({
        ...entry,
        args: entry.args ?? [],
        ts: entry.ts ?? Date.now()
      })),
      screenshots: payload.screenshots ?? {},
      status: 'queued',
      iteration: 0,
      iterations: [],
      maxIterations: project.maxIterations ?? 3,
      patches: [],
      buildLogTail: [],
      consoleHighlights: [],
      summary: undefined,
      artifacts: {}
    });

    const queue = this.getQueue(project.id);
    void queue.enqueue(() => this.processRun(run.id));
    return this.runStore.get(run.id)!;
  }

  private getQueue(projectId: string): ProjectQueue {
    let queue = this.queues.get(projectId);
    if (!queue) {
      queue = new ProjectQueue();
      this.queues.set(projectId, queue);
    }
    return queue;
  }

  private getBuildController(projectId: string): BuildController {
    let controller = this.buildControllers.get(projectId);
    if (!controller) {
      const project = this.projectRegistry.ensure(projectId);
      controller = new BuildController({
        project,
        logger: (message) => this.logger(`[${projectId}] ${message}`)
      });
      this.buildControllers.set(projectId, controller);
    }
    return controller;
  }

  private async processRun(runId: string): Promise<void> {
    const run = this.runStore.get(runId);
    if (!run) {
      this.logger(`[run ${runId}] not found`);
      return;
    }
    const project = this.projectRegistry.ensure(run.projectId);
    const buildController = this.getBuildController(project.id);
    const agentRunner = new AgentRunner({
      project,
      logger: (message) => this.logger(`[agent ${project.id}] ${message}`),
      command: this.claudeCommand
    });

    this.logger(`[run ${runId}] starting`);
    this.runStore.update(runId, { status: 'pausing_build' });

    try {
      await buildController.pause();
      this.runStore.update(runId, { status: 'paused' });
    } catch (error) {
      const message = (error as Error).message;
      this.runStore.update(runId, { status: 'failed', failureReason: `Failed to pause build: ${message}` });
      return;
    }

    let iteration = 0;
    let succeeded = false;
    let lastError: string | undefined;

    while (iteration < (project.maxIterations ?? 3)) {
      iteration += 1;
      this.runStore.update(runId, { status: 'agent_editing', iteration });
      this.logger(`[run ${runId}] iteration ${iteration}`);

      const currentRun = this.runStore.get(runId)!;
      const agentResult = await agentRunner.runIteration(currentRun, iteration);
      const iterationRecord = {
        iteration,
        status: 'agent' as const,
        startedAt: Date.now(),
        notes: agentResult.summary
      };

      if (!agentResult.success) {
        lastError = agentResult.summary;
        this.runStore.update(runId, {
          iterations: [...currentRun.iterations, { ...iterationRecord, completedAt: Date.now(), error: agentResult.summary }],
          failureReason: agentResult.summary,
          status: 'failed'
        });
        break;
      }

      if (agentResult.patches.length === 0) {
        this.runStore.update(runId, {
          status: 'succeeded',
          summary: agentResult.summary,
          iterations: [...currentRun.iterations, { ...iterationRecord, completedAt: Date.now() }]
        });
        succeeded = true;
        break;
      }

      try {
        await applyPatches(agentResult.patches, { repoPath: project.repoPath, logger: (message) => this.logger(`[patch ${project.id}] ${message}`) });
      } catch (error) {
        lastError = (error as Error).message;
        this.runStore.update(runId, {
          status: 'failed',
          failureReason: `Failed to apply patch: ${lastError}`,
          iterations: [...this.runStore.get(runId)!.iterations, { ...iterationRecord, completedAt: Date.now(), error: lastError }]
        });
        await this.safeRestart(buildController);
        return;
      }

      this.runStore.update(runId, {
        status: 'restarting_build',
        patches: agentResult.patches,
        summary: agentResult.summary
      });

      let buildResult;
      try {
        buildResult = await buildController.restart();
      } catch (error) {
        lastError = (error as Error).message;
        this.runStore.update(runId, {
          status: 'failed',
          failureReason: `Build restart failed: ${lastError}`,
          iterations: [...this.runStore.get(runId)!.iterations, { ...iterationRecord, completedAt: Date.now(), status: 'build' as const, error: lastError }]
        });
        return;
      }

      const iterationComplete = {
        ...iterationRecord,
        status: 'build' as const,
        completedAt: Date.now(),
        buildLogTail: buildResult.logs,
        notes: agentResult.summary
      };

      const updatedRun = this.runStore.update(runId, {
        status: buildResult.success ? 'verifying_build' : 'agent_editing',
        buildLogTail: buildResult.logs,
        iterations: [...this.runStore.get(runId)!.iterations, iterationComplete]
      });

      if (buildResult.success) {
        const diff = await getWorkingDiff(project.repoPath);
        this.runStore.update(runId, {
          status: 'succeeded',
          summary: agentResult.summary,
          patches: agentResult.patches,
          artifacts: {
            ...(updatedRun.artifacts ?? {}),
            diff
          },
          buildLogTail: buildResult.logs
        });
        succeeded = true;
        break;
      }

      lastError = buildResult.reason ?? 'Build failed';
    }

    if (!succeeded) {
      this.runStore.update(runId, {
        status: 'failed',
        failureReason: lastError ?? 'Exceeded iteration limit'
      });
    }

    await this.safeRestart(buildController);
  }

  private async safeRestart(controller: BuildController): Promise<void> {
    try {
      await controller.startProcess();
    } catch (error) {
      this.logger(`[build] Failed to resume process: ${(error as Error).message}`);
    }
  }
}

import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';
import type { BuildResult, ProjectConfig } from '../types.js';

const LOG_LIMIT = 800;

export interface BuildControllerOptions {
  project: ProjectConfig;
  logger: (message: string) => void;
}

export class BuildController {
  private readonly project: ProjectConfig;
  private readonly logger: (message: string) => void;
  private process: ReturnType<typeof spawn> | null = null;
  private readonly logLines: string[] = [];

  constructor(options: BuildControllerOptions) {
    this.project = options.project;
    this.logger = options.logger;
  }

  async pause(): Promise<void> {
    this.logger(`[build] Pausing ${this.project.id}`);
    await this.stopProcess();
    this.logger(`[build] Paused ${this.project.id}`);
  }

  async restart(): Promise<BuildResult> {
    await this.stopProcess();
    return this.startProcess();
  }

  async startProcess(): Promise<BuildResult> {
    if (this.process) {
      this.logger(`[build] Process already running for ${this.project.id}`);
      return { success: true, logs: this.getLogTail(), durationMs: 0 };
    }
    const startedAt = Date.now();
    this.logger(`[build] Starting command: ${this.project.startCmd}`);
    const child = spawn(this.project.startCmd, {
      cwd: this.project.workingDirectory ?? this.project.repoPath,
      shell: true,
      env: {
        ...process.env,
        ...(this.project.env ?? {})
      }
    });
    this.process = child;

    child.stdout?.on('data', (chunk: Buffer) => this.appendLog(chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => this.appendLog(chunk.toString()));
    child.on('close', (code, signal) => {
      this.logger(`[build] Process exited code=${code} signal=${signal}`);
      this.process = null;
    });

    const success = await this.waitForSuccessSignal(startedAt);
    const duration = Date.now() - startedAt;
    return { success, logs: this.getLogTail(), durationMs: duration, reason: success ? undefined : 'timeout' };
  }

  async stopProcess(): Promise<void> {
    if (!this.process) {
      return;
    }
    if (this.project.stopCmd) {
      this.logger(`[build] Running stop command: ${this.project.stopCmd}`);
      await runCommand(this.project.stopCmd, this.project.workingDirectory ?? this.project.repoPath, this.project.env);
    } else {
      this.logger('[build] Sending SIGINT to dev server');
      this.process.kill('SIGINT');
    }
    try {
      await Promise.race([
        once(this.process, 'close'),
        sleep(5000)
      ]);
    } catch (error) {
      this.logger(`[build] Force killing process: ${(error as Error).message}`);
      this.process.kill('SIGKILL');
    } finally {
      this.process = null;
    }
  }

  async waitForSuccessSignal(startedAt: number): Promise<boolean> {
    const timeoutMs = 120_000;
    const successRegex = this.project.buildSuccessRegex ? new RegExp(this.project.buildSuccessRegex, 'i') : null;
    const deadline = startedAt + timeoutMs;
    while (Date.now() < deadline) {
      if (successRegex && this.logLines.some((line) => successRegex.test(line))) {
        return true;
      }
      if (this.project.healthUrl) {
        try {
          const response = await fetch(this.project.healthUrl, { method: 'GET' });
          if (response.ok) {
            return true;
          }
        } catch (error) {
          // ignore poll errors
        }
      }
      await sleep(1000);
    }
    return false;
  }

  getLogTail(limit = 120): string[] {
    return this.logLines.slice(-limit);
  }

  private appendLog(line: string) {
    const split = line.replace(/\r/g, '').split('\n');
    for (const entry of split) {
      if (!entry) continue;
      this.logLines.push(entry);
    }
    if (this.logLines.length > LOG_LIMIT) {
      this.logLines.splice(0, this.logLines.length - LOG_LIMIT);
    }
  }
}

async function runCommand(command: string, cwd: string, env?: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: {
        ...process.env,
        ...(env ?? {})
      }
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command failed: ${command} (exit ${code})`));
      }
    });
  });
}

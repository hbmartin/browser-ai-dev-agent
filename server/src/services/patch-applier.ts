import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { AgentPatch } from '../types.js';

export interface PatchApplyOptions {
  repoPath: string;
  logger: (message: string) => void;
}

export async function applyPatches(patches: AgentPatch[], options: PatchApplyOptions): Promise<void> {
  for (const patch of patches) {
    options.logger(`[patch] Applying diff for ${patch.file}`);
    await applySinglePatch(patch.diff, options.repoPath, options.logger);
  }
}

async function applySinglePatch(diff: string, repoPath: string, logger: (message: string) => void): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('git', ['apply', '--3way', '--whitespace=nowarn'], {
      cwd: repoPath
    });
    let stderr = '';
    child.stdin?.write(diff);
    child.stdin?.end();
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        logger(`[patch] git apply failed: ${stderr.trim()}`);
        reject(new Error(`git apply failed with exit ${code}`));
      }
    });
  });
}

export async function getWorkingDiff(repoPath: string): Promise<string> {
  const child = spawn('git', ['diff'], { cwd: repoPath });
  const chunks: Buffer[] = [];
  child.stdout?.on('data', (chunk) => chunks.push(chunk as Buffer));
  await once(child, 'exit');
  return Buffer.concat(chunks).toString('utf8');
}

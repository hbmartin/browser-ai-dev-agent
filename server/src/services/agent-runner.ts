import { spawn } from 'node:child_process';
import type { AgentResult, ProjectConfig, RunRecord } from '../types.js';

export interface AgentRunnerOptions {
  project: ProjectConfig;
  logger: (message: string) => void;
  command?: string;
}

export class AgentRunner {
  private readonly project: ProjectConfig;
  private readonly logger: (message: string) => void;
  private readonly command: string;

  constructor(options: AgentRunnerOptions) {
    this.project = options.project;
    this.logger = options.logger;
    const configured = options.command?.trim() || process.env.CLAUDE_CODE_CMD?.trim();
    const defaultCommand = buildDefaultCommand(this.project.agentModel);
    this.command = configured && configured.length > 0 ? configured : defaultCommand;
  }

  async runIteration(run: RunRecord, iteration: number): Promise<AgentResult> {
    try {
      return await this.invokeClaudeCli(run, iteration);
    } catch (error) {
      const message = (error as Error).message;
      this.logger(`[agent] Claude CLI invocation failed: ${message}`);
      return this.createMockPatch(run, iteration, message);
    }
  }

  private async invokeClaudeCli(run: RunRecord, iteration: number): Promise<AgentResult> {
    if (!this.command) {
      throw new Error('Claude CLI command is not configured. Set CLAUDE_CODE_CMD or provide command in server options.');
    }

    this.logger(`[agent] Running CLI command: ${this.command}`);
    const prompt = this.buildPrompt(run, iteration);

    const child = spawn(this.command, {
      cwd: this.project.repoPath,
      shell: true,
      env: {
        ...process.env
      }
    });

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      this.logger(`[agent stderr] ${text.trim()}`);
    });

    const exitCode: number = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? 0));
      child.stdin?.write(prompt);
      child.stdin?.end();
    });

    if (exitCode !== 0) {
      throw new Error(`Claude CLI exited with code ${exitCode}${stderr ? `: ${stderr.trim()}` : ''}`);
    }

    const parsed = this.parseAgentResult(stdout);
    return parsed;
  }

  private parseAgentResult(output: string): AgentResult {
    const jsonString = extractJsonObject(output);
    const raw = JSON.parse(jsonString) as Partial<AgentResult>;
    const patches = Array.isArray(raw.patches) ? raw.patches : [];
    const summary = typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary : 'No summary provided';
    const rationale = Array.isArray(raw.rationale)
      ? raw.rationale
      : raw.rationale
        ? [String(raw.rationale)]
        : [];

    return {
      success: true,
      patches,
      summary,
      rationale,
      commentary: Array.isArray(raw.commentary) ? raw.commentary : [],
      nextSteps: Array.isArray(raw.nextSteps) ? raw.nextSteps : []
    };
  }

  private buildPrompt(run: RunRecord, iteration: number): string {
    const context = run.elementContext;
    const lines = [
      'You are Update This, an AI agent that edits source code in response to developer requests.',
      'Always respond with strict JSON matching this schema: {"summary": string, "rationale": string[], "patches": [{"file": string, "diff": string}]}.',
      'Do not include markdown fences or additional commentary outside the JSON object.',
      '',
      `Iteration: ${iteration}`,
      `Run ID: ${run.id}`,
      `Prompt: ${run.prompt}`,
      '',
      '--- Element Context ---',
      `URL: ${context.url}`,
      `Title: ${context.title}`,
      `Selectors: ${JSON.stringify(context.selectors)}`,
      `DOM path: ${JSON.stringify(context.domPath)}`,
      `Bounding box: ${JSON.stringify(context.box)}`,
      `Text content: ${context.textContent}`,
      `Computed styles: ${JSON.stringify(context.computedStyles)}`,
      context.surroundingHtml ? `Surrounding HTML: ${context.surroundingHtml}` : undefined,
      '',
      '--- Console Highlights ---',
      (run.consoleLogs ?? [])
        .slice(-6)
        .map((entry) => `${entry.level}: ${JSON.stringify(entry.args)}`)
        .join('\n') || 'None',
      '',
      'Generate precise unified diffs (git format) ready for `git apply --3way`. '
        + 'Include all nearby context needed for a successful patch.'
    ].filter(Boolean) as string[];

    return `${lines.join('\n')}\n`;
  }

  private createMockPatch(run: RunRecord, iteration: number, errorMessage?: string): AgentResult {
    const filePath = `.update-this/runs/${new Date().toISOString().slice(0, 10)}-${run.id}-${iteration}.md`;
    const lines = [
      `# Update This run ${run.id}`,
      '',
      `Prompt: ${run.prompt}`,
      '',
      'Element selectors:',
      '```json',
      JSON.stringify(run.elementContext.selectors, null, 2),
      '```',
      '',
      'Visible text:',
      '',
      run.elementContext.textContent || '(no text)',
      '',
      `Iteration: ${iteration}`,
      `Timestamp: ${new Date().toISOString()}`,
      errorMessage ? `Error: ${errorMessage}` : undefined
    ].filter(Boolean).join('\n');

    const diff = [
      `diff --git a/${filePath} b/${filePath}`,
      'new file mode 100644',
      'index 0000000..1137af1',
      '--- /dev/null',
      `+++ b/${filePath}`,
      '@@\n',
      ...lines.split('\n').map((line) => `+${line}`),
      ''
    ].join('\n');

    return {
      success: false,
      patches: [
        {
          file: filePath,
          diff
        }
      ],
      summary: errorMessage
        ? `Claude CLI failed; wrote context to ${filePath}`
        : 'Recorded prompt context (mock agent) to .update-this/runs',
      rationale: errorMessage ? [errorMessage] : ['Claude Code CLI unavailable, stored prompt metadata for review.']
    };
  }
}

function buildDefaultCommand(model?: string | undefined | null): string {
  const base = 'claude code --json';
  if (!model) {
    return base;
  }
  return `${base} --model ${model}`;
}

function extractJsonObject(output: string): string {
  const first = output.indexOf('{');
  const last = output.lastIndexOf('}');
  if (first === -1 || last === -1 || last <= first) {
    throw new Error('Claude CLI output did not contain a JSON object.');
  }
  return output.slice(first, last + 1);
}

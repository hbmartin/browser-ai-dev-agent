export type RunStatus =
  | 'queued'
  | 'pausing_build'
  | 'paused'
  | 'agent_editing'
  | 'applying_patch'
  | 'restarting_build'
  | 'verifying_build'
  | 'succeeded'
  | 'failed';

export interface ElementContext {
  selectors: {
    css: string;
    short?: string;
    xpath?: string;
  };
  domPath: Array<{
    tag: string;
    id: string | null;
    classes: string[];
    role: string | null;
  }>;
  htmlSnippet: string;
  surroundingHtml?: string | null;
  textContent: string;
  computedStyles: Record<string, string>;
  box?: {
    x: number;
    y: number;
    top: number;
    left: number;
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    devicePixelRatio: number;
  } | null;
  frameworkHints?: Record<string, unknown>;
  url: string;
  title: string;
  viewport: {
    width: number;
    height: number;
  };
  userAgent: string;
  consoleMeta?: Record<string, unknown>;
}

export interface ConsoleLogEntry {
  level: string;
  args: unknown[];
  pageUrl?: string;
  ts: number;
}

export interface RunScreenshots {
  full?: string | null;
  element?: string | null;
}

export interface AgentPatch {
  file: string;
  diff: string;
}

export interface RunRecord {
  id: string;
  projectId: string;
  prompt: string;
  elementContext: ElementContext;
  consoleLogs: ConsoleLogEntry[];
  screenshots: RunScreenshots;
  status: RunStatus;
  iteration: number;
  maxIterations: number;
  createdAt: number;
  updatedAt: number;
  summary?: string;
  patches?: AgentPatch[];
  buildLogTail?: string[];
  consoleHighlights?: string[];
  iterations: Array<RunIterationRecord>;
  artifacts?: Record<string, string | null>;
  failureReason?: string;
}

export interface RunIterationRecord {
  iteration: number;
  status: 'agent' | 'build' | 'repair';
  startedAt: number;
  completedAt?: number;
  notes?: string;
  buildLogTail?: string[];
  patches?: AgentPatch[];
  error?: string;
}

export interface CreateRunInput {
  prompt: string;
  elementContext: ElementContext;
  projectId: string;
  requestId?: string;
  consoleLogs?: ConsoleLogEntry[];
  screenshots?: RunScreenshots;
}

export interface ProjectConfig {
  id: string;
  repoPath: string;
  startCmd: string;
  stopCmd?: string;
  workingDirectory?: string;
  healthUrl?: string;
  buildSuccessRegex?: string;
  maxIterations?: number;
  agentModel?: string;
  toolLimits?: {
    maxSearches?: number;
    maxWrites?: number;
    maxIterations?: number;
  };
  ignoreGlobs?: string[];
  env?: Record<string, string>;
}

export interface BuildResult {
  success: boolean;
  logs: string[];
  durationMs: number;
  reason?: string;
}

export interface AgentResult {
  success: boolean;
  patches: AgentPatch[];
  summary: string;
  rationale?: string[];
  commentary?: string[];
  nextSteps?: string[];
}

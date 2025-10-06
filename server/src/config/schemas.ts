import { z } from 'zod';

export const consoleLogSchema = z.object({
  level: z.string().max(24),
  args: z.array(z.any()).optional(),
  pageUrl: z.string().optional(),
  ts: z.number().optional()
});

export const elementContextSchema = z.object({
  selectors: z.object({
    css: z.string().min(1),
    short: z.string().optional(),
    xpath: z.string().optional()
  }),
  domPath: z.array(z.object({
    tag: z.string(),
    id: z.string().nullable(),
    classes: z.array(z.string()),
    role: z.string().nullable()
  })),
  htmlSnippet: z.string().max(50_000),
  surroundingHtml: z.string().max(50_000).nullable().optional(),
  textContent: z.string().max(10_000),
  computedStyles: z.record(z.string(), z.string()),
  box: z
    .object({
      x: z.number(),
      y: z.number(),
      top: z.number(),
      left: z.number(),
      width: z.number().nonnegative(),
      height: z.number().nonnegative(),
      scrollX: z.number(),
      scrollY: z.number(),
      devicePixelRatio: z.number().min(0.1)
    })
    .nullable()
    .optional(),
  frameworkHints: z.record(z.any()).optional(),
  url: z.string().url(),
  title: z.string().max(1024),
  viewport: z.object({ width: z.number(), height: z.number() }),
  userAgent: z.string(),
  consoleMeta: z.record(z.any()).optional()
});

export const screenshotSchema = z
  .string()
  .startsWith('data:image/png;base64,')
  .max(10_000_000);

export const createRunSchema = z.object({
  prompt: z.string().min(4).max(5000),
  elementContext: elementContextSchema,
  projectId: z.string().min(1),
  requestId: z.string().optional(),
  consoleLogs: z.array(consoleLogSchema).optional(),
  screenshots: z
    .object({
      full: screenshotSchema.nullable().optional(),
      element: screenshotSchema.nullable().optional()
    })
    .optional()
});

export const projectConfigSchema = z.object({
  id: z.string().min(1),
  repoPath: z.string().min(1),
  startCmd: z.string().min(1),
  stopCmd: z.string().optional(),
  workingDirectory: z.string().optional(),
  healthUrl: z.string().url().optional(),
  buildSuccessRegex: z.string().optional(),
  maxIterations: z.number().int().min(1).max(10).default(3),
  agentModel: z.string().optional(),
  toolLimits: z
    .object({
      maxSearches: z.number().int().positive().optional(),
      maxWrites: z.number().int().positive().optional(),
      maxIterations: z.number().int().positive().optional()
    })
    .optional(),
  ignoreGlobs: z.array(z.string()).optional(),
  env: z.record(z.string()).optional()
});

export type CreateRunPayload = z.infer<typeof createRunSchema>;
export type ProjectConfigPayload = z.infer<typeof projectConfigSchema>;

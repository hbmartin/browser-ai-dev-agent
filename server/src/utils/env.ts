export interface ServerEnv {
  port: number;
  authToken?: string;
  projectConfigPath?: string;
  corsOrigins?: string[];
  dbPath?: string;
  claudeCommand?: string;
}

export function loadEnv(): ServerEnv {
  const port = Number(process.env.PORT ?? 4000);
  const authToken = process.env.AUTH_TOKEN || process.env.SERVER_TOKEN;
  const projectConfigPath = process.env.PROJECT_CONFIG_PATH;
  const corsOrigins = process.env.CORS_ORIGINS?.split(',').map((value) => value.trim()).filter(Boolean);
  const dbPath = process.env.DATABASE_PATH || process.env.RUN_DB_PATH;
  const claudeCommand = process.env.CLAUDE_CODE_CMD;
  return {
    port: Number.isFinite(port) ? port : 4000,
    authToken,
    projectConfigPath,
    corsOrigins,
    dbPath,
    claudeCommand
  };
}

import type { Request, Response, NextFunction } from 'express';

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  const status = err instanceof SyntaxError ? 400 : (err as any)?.status ?? 500;
  const message = (err as Error).message ?? 'Unexpected error';
  if (status >= 500) {
    console.error('[server] Unhandled error', err);
  }
  res.status(status).json({ error: message });
}

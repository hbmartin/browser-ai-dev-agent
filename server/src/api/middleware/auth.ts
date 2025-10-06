import type { Request, Response, NextFunction } from 'express';

export function createAuthMiddleware(token?: string) {
  return function requireAuth(req: Request, res: Response, next: NextFunction) {
    if (!token) {
      next();
      return;
    }
    const header = req.headers.authorization;
    const queryToken = typeof req.query.token === 'string' ? (req.query.token as string) : undefined;
    let provided: string | undefined;
    if (header?.startsWith('Bearer ')) {
      provided = header.slice('Bearer '.length).trim();
    } else if (queryToken) {
      provided = queryToken.trim();
    }
    if (!provided) {
      res.status(401).json({ error: 'Missing authentication token' });
      return;
    }
    if (provided !== token) {
      res.status(401).json({ error: 'Invalid token' });
      return;
    }
    next();
  };
}

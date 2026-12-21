import type { Request, Response, NextFunction } from 'express';
import type { UserProfile } from '../../shared/types.js';
import type { CommerceService } from '../services/commerce.js';

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  authToken?: string;
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    return token || null;
  }
  // Support query token exclusively for browser EventSource SSE endpoints which cannot set custom headers.
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export function requireAuth(commerce: CommerceService) {
  return async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Missing bearer token. Provide Authorization: Bearer <token>.',
        });
        return;
      }
      const user = await commerce.authenticateToken(token);
      if (!user) {
        res.status(401).json({
          error: 'INVALID_TOKEN',
          message: 'Bearer token is invalid or expired.',
        });
        return;
      }
      req.user = user;
      req.authToken = token;
      next();
    } catch (err) {
      next(err);
    }
  };
}

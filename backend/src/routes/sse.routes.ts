/**
 * SSE Routes — Authenticated SSE endpoint with stateless JWT token authorization.
 *
 * Requirements (Task 7):
 * - Drop in-memory sseTokens Map.
 * - Token = 60s JWT with type: 'sse' and a runId claim.
 * - Verify signature, expiry, type, and that runId matches the requested run.
 * - Browser flow (GET /sse/token?runId=... then /sse/pipeline/:runId?token=...) preserved.
 */
import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { sseManager } from '../sse/manager.js';
import { authenticateJWT, AuthenticatedRequest } from '../middleware/auth.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

export const sseRouter = Router();

export interface SseTokenPayload {
  userId: string;
  type: 'sse';
  runId: string;
}

/**
 * GET /sse/token — issue a stateless 60-second JWT SSE token.
 * Requires a non-empty runId query param (never issues wildcard '*' tokens).
 */
sseRouter.get('/token', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  const rawRunId = typeof req.query.runId === 'string' ? req.query.runId.trim() : '';
  if (!rawRunId || rawRunId === '*') {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'runId query parameter is required' });
    return;
  }

  const payload: SseTokenPayload = {
    userId: req.user!.userId,
    type: 'sse',
    runId: rawRunId,
  };

  const sseToken = jwt.sign(payload, config.jwtSecret, { expiresIn: '60s' });
  const expiresAt = Date.now() + 60_000;
  res.json({ sseToken, expiresAt });
});

function isLoginJwtPayload(decoded: Record<string, unknown>): boolean {
  return (
    decoded.type === undefined &&
    typeof decoded.userId === 'string' &&
    decoded.userId.length > 0 &&
    typeof decoded.email === 'string' &&
    typeof decoded.role === 'string'
  );
}

/**
 * GET /sse/pipeline/:runId — live event stream.
 * Auth:
 *   - Authorization: Bearer <token> accepts either a valid type:'sse' token for runId OR a valid login JWT.
 *   - ?token=<sseToken> accepts ONLY a valid type:'sse' token bound to runId (never a login JWT or wildcard).
 */
sseRouter.get('/pipeline/:runId', async (req: Request, res: Response) => {
  const runId = String(req.params.runId);

  const authHeader = req.headers.authorization;
  const hasBearer = Boolean(authHeader?.startsWith('Bearer '));
  let tokenStr: string | undefined;

  if (hasBearer) {
    tokenStr = authHeader!.split(' ')[1];
  } else if (typeof req.query.token === 'string' && req.query.token.length > 0) {
    tokenStr = req.query.token;
  }

  if (!tokenStr) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Valid token required for SSE stream' });
    return;
  }

  try {
    const decoded = jwt.verify(tokenStr, config.jwtSecret) as Record<string, unknown>;

    if (decoded.type === 'sse') {
      const tokenRunId = typeof decoded.runId === 'string' ? decoded.runId : '';
      if (!tokenRunId || tokenRunId === '*' || tokenRunId !== runId) {
        logger.warn({ tokenRunId: decoded.runId, requestedRunId: runId }, '[SSE] Token runId does not match requested run');
        res.status(401).json({ error: 'UNAUTHORIZED', message: 'Token runId does not match requested run' });
        return;
      }
    } else if (hasBearer && isLoginJwtPayload(decoded)) {
      // Valid login JWT presented via Authorization: Bearer header
    } else {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid token type (must be sse)' });
      return;
    }
  } catch (err) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Token expired or invalid' });
    return;
  }

  logger.info(`[SSE] Authenticated stream opened for runId: ${runId}`);
  await sseManager.registerSession(runId, req, res);
});

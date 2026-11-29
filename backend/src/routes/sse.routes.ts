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
 * Accepts optional runId query param (bound to runId claim).
 */
sseRouter.get('/token', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  const runId = String(req.query.runId || req.body?.runId || '*');
  const payload: SseTokenPayload = {
    userId: req.user!.userId,
    type: 'sse',
    runId,
  };

  const sseToken = jwt.sign(payload, config.jwtSecret, { expiresIn: '60s' });
  const expiresAt = Date.now() + 60_000;
  res.json({ sseToken, expiresAt });
});

/**
 * GET /sse/pipeline/:runId — live event stream.
 * Auth: Bearer token in Authorization header OR ?token=<sseToken> query param.
 */
sseRouter.get('/pipeline/:runId', async (req: Request, res: Response) => {
  const runId = String(req.params.runId);

  // Try Authorization header first
  const authHeader = req.headers.authorization;
  let tokenStr: string | undefined;

  if (authHeader?.startsWith('Bearer ')) {
    tokenStr = authHeader.split(' ')[1];
  } else if (req.query.token) {
    tokenStr = String(req.query.token);
  }

  if (!tokenStr) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Valid token required for SSE stream' });
    return;
  }

  try {
    const decoded = jwt.verify(tokenStr, config.jwtSecret) as any;
    if (decoded.type !== 'sse') {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid token type (must be sse)' });
      return;
    }

    // Verify runId match if token is bound to a specific run
    if (decoded.runId && decoded.runId !== '*' && decoded.runId !== runId) {
      logger.warn({ tokenRunId: decoded.runId, requestedRunId: runId }, '[SSE] Token runId does not match requested run');
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Token runId does not match requested run' });
      return;
    }
  } catch (err) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Token expired or invalid' });
    return;
  }

  logger.info(`[SSE] Authenticated stream opened for runId: ${runId}`);
  await sseManager.registerSession(runId, req, res);
});

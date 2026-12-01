import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger.js';
import { metrics } from '../observability/metrics.js';

/** Redacts sensitive `secret` and `token` query parameters from URLs before logging. */
export function redactUrlQuerySecrets(rawUrl: string | undefined): string {
  if (!rawUrl) return '';
  return rawUrl.replace(/([?&](?:secret|token)=)([^&#]*)/gi, '$1[REDACTED]');
}

/**
 * Assigns a unique requestId to every inbound HTTP request and threads it
 * through the response header and all log lines for the duration of the request.
 * requestId → runId → jobId correlation: downstream code reads req.requestId.
 */
export function requestLogger(req: Request & { requestId?: string }, res: Response, next: NextFunction): void {
  const requestId = (req.headers['x-request-id'] as string) || crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('x-request-id', requestId);

  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    const safeUrl = redactUrlQuerySecrets(req.originalUrl);
    logger.info({ requestId, method: req.method, url: safeUrl, status: res.statusCode, durationMs: duration }, '[HTTP]');
    metrics.counter(
      'nexagent_http_requests_total',
      { method: req.method, code: res.statusCode, path: req.path.split('/').slice(0, 3).join('/') || '/' },
      1,
      'HTTP requests by method/status/path-prefix'
    );
  });
  next();
}

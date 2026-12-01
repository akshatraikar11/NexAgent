import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger.js';
import { metrics } from '../observability/metrics.js';

/** Redacts sensitive `secret` and `token` query parameters from URLs before logging. */
export function redactUrlQuerySecrets(rawUrl: string | undefined): string {
  if (!rawUrl) return '';
  return rawUrl.replace(/([?&](?:secret|token)=)([^&#]*)/gi, '$1[REDACTED]');
}

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    const safeUrl = redactUrlQuerySecrets(req.originalUrl);
    logger.info(`[HTTP] ${req.method} ${safeUrl} ${res.statusCode} - ${duration}ms`);
    metrics.counter(
      'nexagent_http_requests_total',
      { method: req.method, code: res.statusCode, path: req.path.split('/').slice(0, 3).join('/') || '/' },
      1,
      'HTTP requests by method/status/path-prefix'
    );
  });
  next();
}

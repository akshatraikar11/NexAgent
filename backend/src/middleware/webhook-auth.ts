import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { logger } from '../utils/logger.js';

let mockBypassWarned = false;

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function allowUnsignedWebhooks(): boolean {
  return process.env.MOCK_MODE === 'true' && process.env.NODE_ENV !== 'production';
}

function warnMockBypassOnce(): void {
  if (mockBypassWarned) return;
  mockBypassWarned = true;
  logger.warn('[WEBHOOK] Webhook secrets unset; allowing unsigned webhooks because MOCK_MODE=true');
}

function clientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function rejectUnconfigured(res: Response): void {
  res.status(503).json({ error: 'WEBHOOK_NOT_CONFIGURED', message: 'webhook not configured' });
}

function rejectUnauthorized(res: Response): void {
  res.status(401).json({ error: 'UNAUTHORIZED', message: 'invalid webhook signature' });
}

export function verifyGithubSignature(
  rawBody: Buffer | undefined,
  secret: string,
  header: string | undefined
): boolean {
  if (!rawBody || !header) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return timingSafeEqualUtf8(expected, header);
}

export function verifySentrySignature(
  rawBody: Buffer | undefined,
  secret: string,
  header: string | undefined
): boolean {
  if (!rawBody || !header) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeEqualUtf8(expected, header);
}

export function verifyJiraSecret(provided: string | undefined, secret: string): boolean {
  if (!provided) return false;
  return timingSafeEqualUtf8(provided, secret);
}

export function requireGithubWebhook(req: Request, res: Response, next: NextFunction): void {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    if (allowUnsignedWebhooks()) {
      warnMockBypassOnce();
      next();
      return;
    }
    rejectUnconfigured(res);
    return;
  }

  const header = req.headers['x-hub-signature-256'];
  const headerValue = Array.isArray(header) ? header[0] : header;
  if (!headerValue) {
    logger.warn({ ip: clientIp(req) }, '[WEBHOOK-GITHUB] missing signature header');
    rejectUnauthorized(res);
    return;
  }
  if (!verifyGithubSignature(req.rawBody, secret, headerValue)) {
    logger.warn({ ip: clientIp(req) }, '[WEBHOOK-GITHUB] signature mismatch');
    rejectUnauthorized(res);
    return;
  }
  next();
}

export function requireSentryWebhook(req: Request, res: Response, next: NextFunction): void {
  const secret = process.env.SENTRY_WEBHOOK_SECRET;
  if (!secret) {
    if (allowUnsignedWebhooks()) {
      warnMockBypassOnce();
      next();
      return;
    }
    rejectUnconfigured(res);
    return;
  }

  const header = req.headers['sentry-hook-signature'];
  const headerValue = Array.isArray(header) ? header[0] : header;
  if (!headerValue) {
    logger.warn({ ip: clientIp(req) }, '[WEBHOOK-SENTRY] missing signature header');
    rejectUnauthorized(res);
    return;
  }
  if (!verifySentrySignature(req.rawBody, secret, headerValue)) {
    logger.warn({ ip: clientIp(req) }, '[WEBHOOK-SENTRY] signature mismatch');
    rejectUnauthorized(res);
    return;
  }
  next();
}

export function requireJiraWebhook(req: Request, res: Response, next: NextFunction): void {
  const secret = process.env.JIRA_WEBHOOK_SECRET;
  if (!secret) {
    if (allowUnsignedWebhooks()) {
      warnMockBypassOnce();
      next();
      return;
    }
    rejectUnconfigured(res);
    return;
  }

  const header = req.headers['x-jira-webhook-secret'] ?? req.headers['x-webhook-secret'];
  const headerValue = Array.isArray(header) ? header[0] : header;
  const allowQuerySecret =
    process.env.NODE_ENV !== 'production' &&
    process.env.JIRA_WEBHOOK_ALLOW_QUERY_SECRET === 'true';
  const queryValue =
    allowQuerySecret && typeof req.query.secret === 'string' ? req.query.secret : undefined;
  const provided = headerValue || queryValue;

  if (!provided) {
    logger.warn({ ip: clientIp(req) }, '[WEBHOOK-JIRA] missing shared secret');
    rejectUnauthorized(res);
    return;
  }
  if (!verifyJiraSecret(provided, secret)) {
    logger.warn({ ip: clientIp(req) }, '[WEBHOOK-JIRA] shared secret mismatch');
    rejectUnauthorized(res);
    return;
  }
  next();
}

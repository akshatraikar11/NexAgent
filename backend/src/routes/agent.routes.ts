import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { notifyAgentTaskUpdate } from '../agency/agent-events.js';

export const agentRouter = Router();

export interface AgentDeviceRequest extends Request {
  agentDevice?: {
    id: string;
    name: string;
    platform: string;
    hmacKeyHex?: string;
  };
}

export function hashAgentSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * Signs a task payload with the device's per-device HMAC-SHA256 key.
 * Payload: taskId|deviceId|action|nonce|expiresAtIso
 */
export function signTask(hmacKeyHex: string, taskId: string, deviceId: string, action: string, nonce: string, expiresAt: string): string {
  const payload = [taskId, deviceId, action, nonce, expiresAt].join('|');
  return crypto.createHmac('sha256', Buffer.from(hmacKeyHex, 'hex')).update(payload).digest('hex');
}

export function verifyTaskSignature(hmacKeyHex: string, taskId: string, deviceId: string, action: string, nonce: string, expiresAt: string, sig: string): boolean {
  const expected = signTask(hmacKeyHex, taskId, deviceId, action, nonce, expiresAt);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sig, 'hex'));
  } catch {
    return false;
  }
}

const IssueEnrollmentSchema = z.object({
  ttlSeconds: z.number().int().min(30).max(86400).optional().default(600),
});

const EnrollDeviceSchema = z.object({
  code: z.string().trim().min(8).max(256),
  name: z.string().trim().min(1).max(120),
  platform: z.string().trim().min(1).max(60),
});

const TaskResultSchema = z.object({
  executed: z.boolean(),
  platform: z.string().max(120).optional(),
  actionsTaken: z.array(z.string().max(500)).optional().default([]),
  serviceStatus: z.string().max(80).optional().default('UNKNOWN'),
  dnsFlushed: z.boolean(),
  gatewayPing: z.boolean(),
  commandLogs: z.array(z.string().max(1000)).optional().default([]),
  summary: z.string().max(2000).optional().default(''),
  durationMs: z.number().finite().min(0).max(3_600_000).optional().default(0),
  verificationPassed: z.boolean(),
  errors: z.array(z.string().max(500)).optional().default([]),
  // HMAC signature fields (optional for backward compat with legacy agents without key)
  nonce: z.string().max(64).optional(),
  signature: z.string().max(128).optional(),
});

async function authenticateDeviceToken(
  req: AgentDeviceRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing device Bearer token' });
    return;
  }

  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Empty device Bearer token' });
    return;
  }

  try {
    if (!(await isDatabaseConnected())) {
      res.status(503).json({ error: 'SERVICE_UNAVAILABLE', message: 'Database unavailable' });
      return;
    }

    const tokenHash = hashAgentSecret(rawToken);
    const device = await prisma.agentDevice.findUnique({ where: { tokenHash } });
    if (!device) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid device token' });
      return;
    }

    await prisma.agentDevice.update({
      where: { id: device.id },
      data: { lastSeenAt: new Date() },
    });

    req.agentDevice = { id: device.id, name: device.name, platform: device.platform, hmacKeyHex: device.hmacKeyHex ?? undefined };
    next();
  } catch (err) {
    next(err);
  }
}

// POST /agent/enrollments — ADMIN generates a one-time enrollment code (stored hashed)
agentRouter.post(
  '/enrollments',
  authenticateJWT,
  requireRole('ADMIN'),
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const input = IssueEnrollmentSchema.parse(req.body ?? {});
      const code = crypto.randomBytes(24).toString('hex');
      const codeHash = hashAgentSecret(code);
      const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000);

      const enrollment = await prisma.agentEnrollment.create({
        data: { codeHash, expiresAt },
      });

      res.status(201).json({
        id: enrollment.id,
        code, // Plaintext returned once to admin; DB only holds sha256 hash
        expiresAt: enrollment.expiresAt.toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /agent/devices — ADMIN lists enrolled workstation devices (never exposes tokenHash)
agentRouter.get(
  '/devices',
  authenticateJWT,
  requireRole('ADMIN'),
  async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const devices = await prisma.agentDevice.findMany({
        select: {
          id: true,
          name: true,
          platform: true,
          lastSeenAt: true,
          enrolledAt: true,
        },
        orderBy: { enrolledAt: 'desc' },
      });
      res.json(devices);
    } catch (err) {
      next(err);
    }
  }
);

// POST /agent/enroll — device exchanges valid, unconsumed, unexpired code for a hashed device token
agentRouter.post('/enroll', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = EnrollDeviceSchema.parse(req.body);
    const codeHash = hashAgentSecret(input.code);
    const now = new Date();

    const enrollment = await prisma.agentEnrollment.findUnique({ where: { codeHash } });
    if (!enrollment) {
      res.status(401).json({ error: 'INVALID_CODE', message: 'Enrollment code is invalid' });
      return;
    }
    if (enrollment.usedAt !== null) {
      res.status(400).json({ error: 'CODE_ALREADY_USED', message: 'Enrollment code has already been redeemed' });
      return;
    }
    if (enrollment.expiresAt <= now) {
      res.status(400).json({ error: 'CODE_EXPIRED', message: 'Enrollment code has expired' });
      return;
    }

    const deviceToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashAgentSecret(deviceToken);
    const hmacKeyHex = crypto.randomBytes(32).toString('hex'); // per-device signing key

    const device = await prisma.$transaction(async (tx) => {
      const claimed = await tx.agentEnrollment.updateMany({
        where: { id: enrollment.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw new Error('CODE_CLAIM_CONFLICT');
      return tx.agentDevice.create({
        data: { name: input.name, platform: input.platform, tokenHash, hmacKeyHex, lastSeenAt: now },
      });
    });

    res.status(201).json({
      deviceId: device.id,
      deviceToken,       // bearer token for /agent/tasks polling
      hmacKey: hmacKeyHex, // per-device HMAC key; agent uses this to verify task signatures
      name: device.name,
      platform: device.platform,
      enrolledAt: device.enrolledAt.toISOString(),
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'CODE_CLAIM_CONFLICT') {
      res.status(400).json({ error: 'CODE_INVALID', message: 'Enrollment code is expired or already redeemed' });
      return;
    }
    next(err);
  }
});

// GET /agent/tasks — authenticated device fetches pending tasks (marks EXPIRED/RUNNING atomically)
agentRouter.get('/tasks', authenticateDeviceToken, async (req: AgentDeviceRequest, res: Response, next: NextFunction) => {
  try {
    const deviceId = req.agentDevice!.id;
    const now = new Date();

    const tasks = await prisma.$transaction(async (tx) => {
      await tx.agentTask.updateMany({
        where: { deviceId, status: 'PENDING', expiresAt: { lte: now } },
        data: { status: 'EXPIRED' },
      });

      const pending = await tx.agentTask.findMany({
        where: { deviceId, status: 'PENDING', expiresAt: { gt: now } },
        orderBy: { createdAt: 'asc' },
      });

      if (pending.length > 0) {
        await tx.agentTask.updateMany({
          where: { id: { in: pending.map((t) => t.id) }, status: 'PENDING' },
          data: { status: 'RUNNING' },
        });
      }

      return pending.map((t) => {
        const device = req.agentDevice!;
        const nonce = crypto.randomBytes(16).toString('hex');
        const expiresAtIso = t.expiresAt.toISOString();
        // Sign only if device has an HMAC key (new enrollments); legacy devices without key skip signing
        const sig = req.agentDevice?.hmacKeyHex
          ? signTask(req.agentDevice.hmacKeyHex, t.id, device.id, t.action, nonce, expiresAtIso)
          : undefined;
        return {
          id: t.id,
          action: t.action,
          status: 'RUNNING' as const,
          createdAt: t.createdAt.toISOString(),
          expiresAt: expiresAtIso,
          nonce,
          ...(sig ? { signature: sig } : {}),
        };
      });
    });

    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

// POST /agent/tasks/:id/result — authenticated device reports remediation & verification telemetry
agentRouter.post(
  '/tasks/:id/result',
  authenticateDeviceToken,
  async (req: AgentDeviceRequest, res: Response, next: NextFunction) => {
    try {
      const taskId = String(req.params.id);
      const parsedResult = TaskResultSchema.parse(req.body);
      const now = new Date();

      const task = await prisma.agentTask.findUnique({ where: { id: taskId } });
      if (!task) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Agent task not found' });
        return;
      }

      if (task.deviceId !== req.agentDevice!.id) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'Task does not belong to this device' });
        return;
      }

      if (task.status === 'DONE' || task.status === 'EXPIRED') {
        res.status(409).json({ error: 'INVALID_TASK_STATE', message: `Task is already ${task.status}` });
        return;
      }

      if (task.expiresAt <= now) {
        await prisma.agentTask.update({
          where: { id: taskId },
          data: { status: 'EXPIRED' },
        });
        notifyAgentTaskUpdate(taskId);
        res.status(409).json({ error: 'TASK_EXPIRED', message: 'Task TTL expired before result submission' });
        return;
      }

      // Fail closed on devices enrolled with an HMAC key (all current enrollments)
      const hmacKey = req.agentDevice!.hmacKeyHex;
      if (hmacKey) {
        if (!parsedResult.nonce || !parsedResult.signature) {
          res.status(401).json({
            error: 'MISSING_SIGNATURE',
            message: 'Task HMAC nonce and signature are required for signed devices',
          });
          return;
        }
        const valid = verifyTaskSignature(
          hmacKey, task.id, task.deviceId, task.action,
          parsedResult.nonce, task.expiresAt.toISOString(), parsedResult.signature
        );
        if (!valid) {
          res.status(401).json({ error: 'INVALID_SIGNATURE', message: 'Task HMAC signature is invalid or expired' });
          return;
        }
      }

      const nextStatus = parsedResult.executed ? 'DONE' : 'FAILED';
      const updated = await prisma.agentTask.update({
        where: { id: taskId },
        data: {
          status: nextStatus,
          result: JSON.parse(JSON.stringify(parsedResult)),
        },
      });

      notifyAgentTaskUpdate(taskId);

      res.json({
        id: updated.id,
        status: updated.status,
      });
    } catch (err) {
      next(err);
    }
  }
);

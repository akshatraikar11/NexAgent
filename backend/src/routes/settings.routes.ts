import crypto from 'crypto';
import { Router, Response, Request } from 'express';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { loadCCEPWeights } from '../ccep/weights.js';
import { getActivePolicy, invalidatePolicyCache } from '../ccep/policy.js';
import { DEFAULT_REVERSIBILITY_MAP } from '../ccep/signals.js';
import { DEFAULT_CCEP_THRESHOLD } from '../ccep/constants.js';
import { UpdateSettingsInputSchema, CCEPWeightsSchema } from '../schemas/settings.schema.js';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { config } from '../config/index.js';
import { z } from 'zod';

export const settingsRouter = Router();

function secretsEqual(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

settingsRouter.get('/', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const policy = await getActivePolicy();
    let updatedAt = new Date().toISOString();
    if (await isDatabaseConnected()) {
      const settings = await prisma.settings.findUnique({ where: { id: 'singleton' }, select: { updatedAt: true } });
      if (settings?.updatedAt) updatedAt = settings.updatedAt.toISOString();
    }

    res.json({
      version: policy.version,
      ccepThreshold: policy.threshold,
      weights: policy.weights,
      reversibilityMap: policy.reversibilityMap,
      updatedAt,
    });
  } catch (error) {
    next(error);
  }
});

settingsRouter.put('/', authenticateJWT, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const input = UpdateSettingsInputSchema.parse(req.body);
    const defaultWeights = loadCCEPWeights();

    const settings = await prisma.settings.upsert({
      where: { id: 'singleton' },
      update: {
        version: { increment: 1 },
        ...(input.ccepThreshold !== undefined && { ccepThreshold: input.ccepThreshold }),
        ...(input.weights !== undefined && { weights: JSON.parse(JSON.stringify(input.weights)) }),
        ...(input.reversibilityMap !== undefined && { reversibilityMap: JSON.parse(JSON.stringify(input.reversibilityMap)) }),
      },
      create: {
        id: 'singleton',
        version: 1,
        ccepThreshold: input.ccepThreshold ?? DEFAULT_CCEP_THRESHOLD,
        weights: JSON.parse(JSON.stringify(input.weights ?? defaultWeights)),
        reversibilityMap: JSON.parse(JSON.stringify(input.reversibilityMap ?? DEFAULT_REVERSIBILITY_MAP)),
      },
    });

    invalidatePolicyCache();

    // Record weight history entry whenever weights are updated
    if (input.weights) {
      const dbConnected = await isDatabaseConnected();
      if (dbConnected) {
        try {
          await prisma.weightHistory.create({
            data: {
              w1: input.weights.w1,
              w2: input.weights.w2,
              w3: input.weights.w3,
              w4: input.weights.w4,
              source: 'manual',
            },
          });
        } catch (_) {
          // Non-fatal: history recording failure does not block settings update
        }
      }
    }

    res.json(settings);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /settings/weight-history
 * Returns time-series of w1–w4 weight changes for the Weight Drift Analytics page.
 */
settingsRouter.get('/weight-history', authenticateJWT, async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const dbConnected = await isDatabaseConnected();
    if (!dbConnected) {
      res.json([]);
      return;
    }

    const history = await prisma.weightHistory.findMany({
      orderBy: { createdAt: 'asc' },
      take: 200,
    });

    res.json(history);
  } catch (error) {
    next(error);
  }
});

const FittedWeightsSchema = CCEPWeightsSchema.and(
  z.object({
    source: z.enum(['fit_weights', 'manual']).default('fit_weights'),
  })
);

/**
 * POST /settings/record-fitted-weights
 * Called by fit_weights.py after offline fitting to record WeightHistory.
 * Fails closed when FIT_WEIGHTS_SECRET is unset (503) and uses timing-safe equality.
 */
settingsRouter.post('/record-fitted-weights', async (req: Request, res: Response, next) => {
  try {
    const expectedSecret = process.env.FIT_WEIGHTS_SECRET ?? config.fitWeightsSecret;
    if (!expectedSecret) {
      res.status(503).json({
        error: 'SERVICE_UNAVAILABLE',
        message: 'FIT_WEIGHTS_SECRET is not configured on server',
      });
      return;
    }

    const provided = req.headers['x-fit-weights-secret'];
    if (!secretsEqual(provided, expectedSecret)) {
      res.status(401).json({ error: 'Invalid fit-weights secret' });
      return;
    }

    const input = FittedWeightsSchema.parse(req.body);
    const dbConnected = await isDatabaseConnected();

    if (dbConnected) {
      await prisma.settings.upsert({
        where: { id: 'singleton' },
        update: {
          version: { increment: 1 },
          weights: { w1: input.w1, w2: input.w2, w3: input.w3, w4: input.w4 },
        },
        create: {
          id: 'singleton',
          version: 1,
          ccepThreshold: DEFAULT_CCEP_THRESHOLD,
          weights: { w1: input.w1, w2: input.w2, w3: input.w3, w4: input.w4 },
          reversibilityMap: DEFAULT_REVERSIBILITY_MAP,
        },
      });
      invalidatePolicyCache();

      await prisma.weightHistory.create({
        data: {
          w1: input.w1,
          w2: input.w2,
          w3: input.w3,
          w4: input.w4,
          source: input.source,
        },
      });
    }

    res.json({ success: true, recorded: dbConnected });
  } catch (error) {
    next(error);
  }
});

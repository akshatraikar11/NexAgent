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
import { getExecutionMode } from '../ccep/types.js';
import { ALLOWED_REMEDIATION_ACTIONS } from '../agency/host-remediation.js';
import { getCmdbTopology, updateCmdbNode, resetCmdbTopology } from '../ccep/cmdb.js';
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

const CmdbUpdateSchema = z.object({
  reset: z.boolean().optional(),
  id: z.string().min(1).optional(),
  tier: z.enum(['CRITICAL_CORE', 'HIGH_DEPENDENCY', 'STANDARD', 'EDGE']).optional(),
  reversibilityFloor: z.number().min(0).max(1).optional(),
  dependsOn: z.array(z.string()).optional(),
  dependedBy: z.array(z.string()).optional(),
});

/**
 * GET /settings/connectors
 * Returns live readiness & execution gating status for every external/host connector
 * without exposing secret tokens or raw credentials.
 */
settingsRouter.get('/connectors', authenticateJWT, async (_req: AuthenticatedRequest, res: Response, next) => {
  try {
    const executionMode = getExecutionMode();
    const mockMode = config.mockMode;

    const jiraConfigured = Boolean(process.env.JIRA_BASE_URL && process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN);
    const githubConfigured = Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_REPO);
    const slackConfigured = Boolean(process.env.SLACK_BOT_TOKEN);
    const sentryConfigured = Boolean(config.sentryAuthToken);
    const pagerdutyConfigured = Boolean(process.env.PAGERDUTY_ROUTING_KEY || process.env.PAGERDUTY_API_TOKEN);
    const oktaConfigured = Boolean(process.env.OKTA_DOMAIN && process.env.OKTA_API_TOKEN);
    const activeExecutor = (process.env.REMEDIATION_EXECUTOR || '').trim().toLowerCase() || (mockMode ? 'mock' : 'local');

    res.json({
      executionMode,
      mockMode,
      shadowNote: executionMode === 'shadow'
        ? 'Server defaults to Shadow dry-run unless EXECUTION_MODE=auto or a run passes liveTarget/executeActions.'
        : 'Server is configured for live autonomous side-effect execution (EXECUTION_MODE=auto).',
      connectors: [
        {
          id: 'jira',
          name: 'Jira Cloud REST v3',
          category: 'Ticketing',
          configured: jiraConfigured,
          mode: !mockMode && jiraConfigured ? (executionMode === 'auto' ? 'LIVE_AUTO' : 'SHADOW_READY') : 'MOCK',
          capabilities: ['getIssue', 'createComment', 'transitionIssue'],
        },
        {
          id: 'slack',
          name: 'Slack Web API',
          category: 'ChatOps & Confirmation',
          configured: slackConfigured,
          mode: !mockMode && slackConfigured ? (executionMode === 'auto' ? 'LIVE_AUTO' : 'SHADOW_READY') : 'MOCK',
          capabilities: ['postMessage', 'postResolutionConfirmation', 'postAlert'],
        },
        {
          id: 'github',
          name: 'GitHub REST API',
          category: 'SCM & CI/CD',
          configured: githubConfigured,
          mode: !mockMode && githubConfigured ? (executionMode === 'auto' ? 'LIVE_AUTO' : 'SHADOW_READY') : 'MOCK',
          capabilities: ['createIssue', 'createPullRequest', 'getCheckRuns'],
        },
        {
          id: 'sentry',
          name: 'Sentry Error API',
          category: 'Observability',
          configured: sentryConfigured,
          mode: !mockMode && sentryConfigured ? (executionMode === 'auto' ? 'LIVE_AUTO' : 'SHADOW_READY') : 'MOCK',
          capabilities: ['getIssue', 'resolveIssue'],
        },
        {
          id: 'pagerduty',
          name: 'PagerDuty Events v2',
          category: 'On-Call Escalation',
          configured: pagerdutyConfigured,
          mode: !mockMode && pagerdutyConfigured ? (executionMode === 'auto' ? 'LIVE_AUTO' : 'SHADOW_READY') : 'MOCK',
          capabilities: ['triggerIncident', 'acknowledge'],
        },
        {
          id: 'okta',
          name: 'Okta / IAM Session Store',
          category: 'Identity & Access',
          configured: oktaConfigured || true,
          mode: oktaConfigured && !mockMode ? 'LIVE_HYBRID' : 'LOCAL_DB_HYBRID',
          capabilities: ['purgeExpiredEnrollmentTokens', 'idpHealthCheck'],
        },
        {
          id: 'host_executor',
          name: `Host Remediation Engine (${activeExecutor})`,
          category: 'Endpoint / OS',
          configured: true,
          mode: activeExecutor.toUpperCase(),
          platform: process.platform,
          capabilities: [...ALLOWED_REMEDIATION_ACTIONS],
        },
        {
          id: 'shoppulse_mcp',
          name: 'ShopPulse Live Website MCP',
          category: 'Target Sandbox',
          configured: true,
          mode: 'MCP_STDIO',
          capabilities: ['get_system_health', 'apply_remediation', 'verify_resolution'],
        },
      ],
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /settings/cmdb
 * Returns the live CMDB service dependency topology graph used for blast-radius assessment.
 */
settingsRouter.get('/cmdb', authenticateJWT, (_req: AuthenticatedRequest, res: Response) => {
  res.json({ nodes: getCmdbTopology() });
});

/**
 * PUT /settings/cmdb
 * Updates a CMDB service node (tier, reversibilityFloor, dependencies) or resets topology.
 */
settingsRouter.put(
  '/cmdb',
  authenticateJWT,
  requireRole('ADMIN'),
  (req: AuthenticatedRequest, res: Response, next) => {
    try {
      const parsed = CmdbUpdateSchema.parse(req.body);
      if (parsed.reset) {
        res.json({ updated: null, nodes: resetCmdbTopology() });
        return;
      }
      if (!parsed.id) {
        res.status(400).json({ error: 'id is required unless reset=true' });
        return;
      }
      const updated = updateCmdbNode(parsed.id, {
        tier: parsed.tier,
        reversibilityFloor: parsed.reversibilityFloor,
        dependsOn: parsed.dependsOn,
        dependedBy: parsed.dependedBy,
      });
      if (!updated) {
        res.status(404).json({ error: `CMDB node '${parsed.id}' not found` });
        return;
      }
      res.json({ updated, nodes: getCmdbTopology() });
    } catch (error) {
      next(error);
    }
  }
);

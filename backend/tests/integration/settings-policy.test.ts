import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma, isDatabaseConnected } from '../../src/db/client.js';
import * as dbModule from '../../src/db/client.js';
import { getActivePolicy, invalidatePolicyCache } from '../../src/ccep/policy.js';
import { buildInitialContext } from '../../src/orchestrator/build-context.js';
import { makeCcepEvaluateStep } from '../../src/pipelines/shared/ccep-step.js';
import { getActionReversibilityWeight } from '../../src/ccep/signals.js';
import { loadCCEPWeights } from '../../src/ccep/weights.js';

describe('Phase 4 — Active Policy from DB Settings, Validation & FIT_WEIGHTS_SECRET', () => {
  const app = createApp();
  const originalEnv = { ...process.env };
  const adminToken = jwt.sign(
    { userId: 'phase4-admin', email: 'admin@nexagent.test', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  let savedSingleton: any = null;

  beforeEach(async () => {
    invalidatePolicyCache();
    vi.restoreAllMocks();
    if (await isDatabaseConnected()) {
      savedSingleton = await prisma.settings.findUnique({ where: { id: 'singleton' } });
    }
  });

  afterEach(async () => {
    invalidatePolicyCache();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    if (await isDatabaseConnected()) {
      if (savedSingleton) {
        await prisma.settings.upsert({
          where: { id: 'singleton' },
          update: {
            ccepThreshold: savedSingleton.ccepThreshold,
            weights: savedSingleton.weights,
            reversibilityMap: savedSingleton.reversibilityMap,
            version: savedSingleton.version,
          },
          create: {
            id: 'singleton',
            ccepThreshold: savedSingleton.ccepThreshold,
            weights: savedSingleton.weights,
            reversibilityMap: savedSingleton.reversibilityMap,
            version: savedSingleton.version,
          },
        });
      } else {
        await prisma.settings.deleteMany({ where: { id: 'singleton' } }).catch(() => {});
      }
    }
  });

  it('PUT /settings updates threshold, flips a borderline decision on next run, and increments policyVersion', async () => {
    if (!(await isDatabaseConnected())) return;

    const ccepStep = makeCcepEvaluateStep({
      signals: (_ctx, policy) => ({
        confidence: 0.80, // 0.2562*(0.20) + 0.2260*(0.10) + 0 + 0.3502*(0.30) = 0.05124 + 0.0226 + 0.10506 = 0.1789
        priorErrorRate: 0.10,
        reversibility: getActionReversibilityWeight('jira_comment', policy.reversibilityMap),
        categoryName: 'IT_SUPPORT',
      }),
    });

    // 1. Put threshold = 0.32 -> score ~0.18 < 0.32 -> AUTO_RESOLVE
    const resLowRisk = await request(app)
      .put('/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ccepThreshold: 0.32,
        weights: { w1: 0.2562, w2: 0.226, w3: 0.1677, w4: 0.3502 },
      });
    expect(resLowRisk.status).toBe(200);

    const ctx1 = buildInitialContext('TICKET_TRIAGE', { runId: 'p4-run-1', category: 'IT_SUPPORT' });
    expect(ctx1.threshold).toBeUndefined(); // Not baked in at enqueue!
    const eval1 = await ccepStep.execute(ctx1);
    expect(eval1.decision).toBe('AUTO_RESOLVE');
    const v1 = eval1.signalBreakdown?.policyVersion;
    expect(typeof v1).toBe('number');

    // 2. Tightening threshold to 0.12 flips identical inputs to ESCALATE on next run!
    const resTight = await request(app)
      .put('/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ccepThreshold: 0.12 });
    expect(resTight.status).toBe(200);

    const ctx2 = buildInitialContext('TICKET_TRIAGE', { runId: 'p4-run-2', category: 'IT_SUPPORT' });
    const eval2 = await ccepStep.execute(ctx2);
    expect(eval2.threshold).toBe(0.12);
    expect(eval2.decision).toBe('ESCALATE');
    expect(eval2.signalBreakdown?.policyVersion).toBe((v1 as number) + 1);
  });

  it('PUT /settings changing weights & reversibilityMap changes CCEP score and getActionReversibilityWeight', async () => {
    if (!(await isDatabaseConnected())) return;

    await request(app)
      .put('/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ccepThreshold: 0.32,
        weights: { w1: 0.10, w2: 0.10, w3: 0.10, w4: 0.70 },
        reversibilityMap: { slack_notification: 0.1, jira_comment: 0.80, auto_merge_pr: 0.3, status_change: 0.5, prod_deploy: 1.0 },
      });

    const active = await getActivePolicy();
    expect(active.weights.w4).toBe(0.7);
    expect(getActionReversibilityWeight('jira_comment')).toBe(0.8);

    const ccepStep = makeCcepEvaluateStep({
      signals: (_ctx, policy) => ({
        confidence: 0.90,
        priorErrorRate: 0.10,
        reversibility: getActionReversibilityWeight('jira_comment', policy.reversibilityMap),
      }),
    });

    const res = await ccepStep.execute(buildInitialContext('TICKET_TRIAGE', { runId: 'p4-weights-1' }));
    // 0.1*(0.1) + 0.1*(0.1) + 0 + 0.7*(0.8) = 0.01 + 0.01 + 0.56 = 0.58 >= 0.32
    expect(res.ccepScore).toBeCloseTo(0.58, 3);
    expect(res.decision).toBe('ESCALATE');
    expect(res.signalBreakdown?.policyVersion).toBe(active.version);
  });

  it('DB-offline fallback uses weights.json, config threshold, and default reversibility map', async () => {
    invalidatePolicyCache();
    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);

    const policy = await getActivePolicy();
    const diskWeights = loadCCEPWeights();
    expect(policy.weights).toEqual(diskWeights);
    expect(policy.threshold).toBe(0.32);
    expect(policy.reversibilityMap.auto_merge_pr).toBe(0.3);
    expect(policy.version).toBe(1);
  });

  it('rejects invalid PUT /settings payloads (negative/zero weight, non-unit sum, bad threshold/reversibility)', async () => {
    const badPayloads = [
      { weights: { w1: 0, w2: 0.4, w3: 0.3, w4: 0.3 } }, // w1 <= 0
      { weights: { w1: 0.5, w2: 0.5, w3: 0.5, w4: 0.5 } }, // sum = 2.0 != 1.0
      { ccepThreshold: 0 }, // <= 0
      { ccepThreshold: 1.2 }, // > 1
      { reversibilityMap: { custom_action: 1.5 } }, // > 1
    ];

    for (const payload of badPayloads) {
      const res = await request(app)
        .put('/settings')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(payload);
      expect(res.status).toBe(400);
    }
  });

  it('POST /settings/record-fitted-weights fails closed when FIT_WEIGHTS_SECRET unset or invalid', async () => {
    delete process.env.FIT_WEIGHTS_SECRET;
    const unconfigured = await request(app)
      .post('/settings/record-fitted-weights')
      .set('X-Fit-Weights-Secret', '')
      .send({ w1: 0.2562, w2: 0.226, w3: 0.1677, w4: 0.3502 });
    expect(unconfigured.status).toBe(503);

    process.env.FIT_WEIGHTS_SECRET = 'top-secret-fit-key';
    const wrongSecret = await request(app)
      .post('/settings/record-fitted-weights')
      .set('X-Fit-Weights-Secret', 'wrong-key')
      .send({ w1: 0.2562, w2: 0.226, w3: 0.1677, w4: 0.3502 });
    expect(wrongSecret.status).toBe(401);
  });
});

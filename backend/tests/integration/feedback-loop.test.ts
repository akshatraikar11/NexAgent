import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma, isDatabaseConnected } from '../../src/db/client.js';
import { recordDecision } from '../../src/pipelines/shared/record-decision.js';
import { makeCcepEvaluateStep } from '../../src/pipelines/shared/ccep-step.js';
import { getBlendedErrorRate } from '../../src/ccep/signals.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';
import { CI_TRIAGE_STEPS } from '../../src/pipelines/ci-triage.pipeline.js';
import { BUILD_DEPLOY_STEPS } from '../../src/pipelines/build-deploy.pipeline.js';
import { MERGEGATE_STEPS } from '../../src/pipelines/mergegate.pipeline.js';
import { runPipeline } from '../../src/orchestrator/runner.js';

describe('Phase 3 — Real SECI Feedback Loop, Atomic Counters, Clamping & Non-Ticket Categories', () => {
  const app = createApp();
  const createdRunIds: string[] = [];
  const createdCategoryNames: string[] = [];
  const adminToken = jwt.sign(
    { userId: `phase3-admin-${Date.now()}`, email: 'admin@nexagent.test', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  beforeEach(async () => {
    process.env.MOCK_MODE = 'true';
    process.env.MERGEGATE_MODE = 'auto';
    if (await isDatabaseConnected()) {
      await prisma.category.updateMany({
        where: { name: { in: ['CI:flaky', 'CI:regression', 'BUILD:transient', 'BUILD:persistent', 'MERGEGATE:routine', 'MERGEGATE:high_risk'] } },
        data: { totalDecisions: 0, overrideCount: 0 },
      }).catch(() => {});
    }
  });

  afterEach(async () => {
    if (!(await isDatabaseConnected())) return;
    try {
      if (createdRunIds.length > 0) {
        const decs = await prisma.decision.findMany({
          where: { pipelineRunId: { in: createdRunIds } },
          select: { id: true },
        });
        const decIds = decs.map((d) => d.id);
        if (decIds.length > 0) {
          await prisma.humanOverride.deleteMany({ where: { decisionId: { in: decIds } } });
          await prisma.decision.deleteMany({ where: { id: { in: decIds } } });
        }
        await prisma.stepLog.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
        await prisma.pipelineRun.deleteMany({ where: { id: { in: createdRunIds } } });
        createdRunIds.length = 0;
      }
      if (createdCategoryNames.length > 0) {
        await prisma.category.deleteMany({ where: { name: { in: [...createdCategoryNames] } } });
        createdCategoryNames.length = 0;
      }
      await prisma.category.updateMany({
        where: { name: { in: ['CI:flaky', 'CI:regression', 'BUILD:transient', 'BUILD:persistent', 'MERGEGATE:routine', 'MERGEGATE:high_risk'] } },
        data: { totalDecisions: 0, overrideCount: 0 },
      });
    } catch (_) {}
  });

  it('after N runs Category.totalDecisions === N, and override is idempotent & raises historicalErrorRate', async () => {
    if (!(await isDatabaseConnected())) return;

    const catName = `PHASE3_CAT_${Date.now()}`;
    createdCategoryNames.push(catName);
    const cat = await prisma.category.create({
      data: { name: catName, description: 'Phase 3 test category' },
    });

    const baselineRate = await getBlendedErrorRate(cat.id, 0.10, 10);
    expect(baselineRate).toBe(0.10);

    // Execute N=3 persisted decisions
    let lastDecisionId: string | null = null;
    for (let i = 0; i < 3; i++) {
      const runId = `phase3-run-${Date.now()}-${i}`;
      createdRunIds.push(runId);
      await prisma.pipelineRun.create({ data: { id: runId, type: 'TICKET_TRIAGE', status: 'RUNNING' } });

      const ctx = makeTestCtx({
        runId,
        pipelineType: 'TICKET_TRIAGE',
        category: catName,
        categoryId: cat.id,
        decision: 'AUTO_RESOLVE',
        ccepScore: 0.15,
      });
      await recordDecision(ctx);
      const saved = await prisma.decision.findFirst({ where: { pipelineRunId: runId } });
      expect(saved?.categoryId).toBe(cat.id);
      lastDecisionId = saved!.id;
    }

    const afterThree = await prisma.category.findUnique({ where: { id: cat.id } });
    expect(afterThree!.totalDecisions).toBe(3);
    expect(afterThree!.overrideCount).toBe(0);

    const rateBeforeOverride = await getBlendedErrorRate(cat.id, 0.10, 10);
    // (0 + 1) / (3 + 10) = 1/13 = 0.0769
    expect(rateBeforeOverride).toBe(0.0769);

    // Override once -> 201 Created, overrideCount -> 1
    const ovRes1 = await request(app)
      .post(`/decisions/${lastDecisionId}/override`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ overriddenDecision: 'ESCALATE', reason: 'Human corrected false auto-resolve' });
    expect(ovRes1.status).toBe(201);

    // Double override on same decision -> idempotent 200, overrideCount stays 1
    const ovRes2 = await request(app)
      .post(`/decisions/${lastDecisionId}/override`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ overriddenDecision: 'ESCALATE', reason: 'Duplicate click' });
    expect(ovRes2.status).toBe(200);
    expect(ovRes2.body.id).toBe(ovRes1.body.id);

    const afterOverride = await prisma.category.findUnique({ where: { id: cat.id } });
    expect(afterOverride!.totalDecisions).toBe(3);
    expect(afterOverride!.overrideCount).toBe(1);
    expect(afterOverride!.overrideCount).toBeLessThanOrEqual(afterOverride!.totalDecisions);

    const rateAfterOverride = await getBlendedErrorRate(cat.id, 0.10, 10);
    expect(rateAfterOverride).toBeGreaterThan(rateBeforeOverride);

    // Next evaluation sees raised historicalErrorRate
    const ccepStep = makeCcepEvaluateStep({
      signals: () => ({
        confidence: 0.9,
        priorErrorRate: 0.10,
        reversibility: 0.3,
        categoryName: catName,
      }),
    });
    const nextCtx = await ccepStep.execute(
      makeTestCtx({ runId: 'phase3-eval-next', category: catName, categoryId: cat.id })
    );
    expect(nextCtx.historicalErrorRate).toBe(rateAfterOverride);
  });

  it('wires windowed + time-decayed rate when >= 5 Decision rows exist and clamps analytics/kb rates to [0, 1]', async () => {
    if (!(await isDatabaseConnected())) return;

    const catName = `PHASE3_WINDOW_${Date.now()}`;
    createdCategoryNames.push(catName);
    const cat = await prisma.category.create({
      data: { name: catName, totalDecisions: 5, overrideCount: 12 }, // Intentionally corrupted >100% overrideCount
    });

    // Create 5 recent Decision rows so >=5 branch activates cleanly
    const fiveRunIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const runId = `phase3-win-${Date.now()}-${i}`;
      createdRunIds.push(runId);
      fiveRunIds.push(runId);
      await prisma.pipelineRun.create({ data: { id: runId, type: 'TICKET_TRIAGE', status: 'COMPLETED' } });
      const dec = await prisma.decision.create({
        data: {
          pipelineRunId: runId,
          categoryId: cat.id,
          ccepScore: 0.2,
          threshold: 0.32,
          decision: 'AUTO_RESOLVE',
          modelConfidence: 0.85,
          historicalErrorRate: 0.1,
          actionReversibilityWeight: 0.3,
          signalBreakdown: {},
        },
      });
      if (i < 2) {
        await prisma.humanOverride.create({
          data: {
            decisionId: dec.id,
            originalDecision: 'AUTO_RESOLVE',
            overriddenDecision: 'ESCALATE',
            reason: 'Window test override',
          },
        });
      }
    }

    const blended = await getBlendedErrorRate(cat.id, 0.10, 10);
    expect(blended).toBeGreaterThan(0);
    expect(blended).toBeLessThanOrEqual(1);

    const [analyticsRes, kbRes] = await Promise.all([
      request(app).get('/analytics/categories/top').set('Authorization', `Bearer ${adminToken}`),
      request(app).get('/kb/analytics').set('Authorization', `Bearer ${adminToken}`),
    ]);
    expect(analyticsRes.status).toBe(200);
    expect(kbRes.status).toBe(200);

    for (const item of analyticsRes.body) {
      expect(item.overrideRate).toBeGreaterThanOrEqual(0);
      expect(item.overrideRate).toBeLessThanOrEqual(1);
    }
    for (const item of kbRes.body.categories) {
      expect(item.overrideRate).toBeGreaterThanOrEqual(0);
      expect(item.overrideRate).toBeLessThanOrEqual(1);
    }
  });

  it('CI_TRIAGE, BUILD_DEPLOY, and MERGEGATE record categoryId & overrides raise subsequent item rates', async () => {
    if (!(await isDatabaseConnected())) return;

    const workflows = [
      {
        type: 'CI_TRIAGE' as const,
        steps: CI_TRIAGE_STEPS,
        metadata: { ciRunId: 'RUN-1002' },
        actionType: 'status_change',
        expectedCat: 'CI:flaky',
      },
      {
        type: 'BUILD_DEPLOY' as const,
        steps: BUILD_DEPLOY_STEPS,
        metadata: { buildId: 'BUILD-501' },
        actionType: 'status_change',
        expectedCat: 'BUILD:transient',
      },
      {
        type: 'MERGEGATE' as const,
        steps: MERGEGATE_STEPS,
        metadata: { prNumber: '42' },
        actionType: 'auto_merge_pr',
        expectedCat: 'MERGEGATE:routine',
      },
    ];

    for (const wf of workflows) {
      const run1 = `phase3-${wf.type.toLowerCase()}-1-${Date.now()}`;
      createdRunIds.push(run1);
      await prisma.pipelineRun.create({ data: { id: run1, type: wf.type, status: 'PENDING' } });

      const ctx1 = await runPipeline(
        wf.steps,
        makeTestCtx({
          runId: run1,
          pipelineType: wf.type,
          metadata: { ...wf.metadata },
          actionType: wf.actionType,
          threshold: 0.32,
        }),
        { backoffBaseMs: 1 }
      );

      expect(ctx1.category).toBe(wf.expectedCat);
      expect(ctx1.categoryId).toBeDefined();
      const firstRate = ctx1.historicalErrorRate;

      const dec1 = await prisma.decision.findFirst({ where: { pipelineRunId: run1 } });
      expect(dec1).not.toBeNull();
      expect(dec1!.categoryId).toBe(ctx1.categoryId);

      // Override via HTTP without any Ticket row
      const ov = await request(app)
        .post(`/decisions/${dec1!.id}/override`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ overriddenDecision: 'ESCALATE', reason: `Override on ${wf.type}` });
      expect(ov.status).toBe(201);

      const run2 = `phase3-${wf.type.toLowerCase()}-2-${Date.now()}`;
      createdRunIds.push(run2);
      await prisma.pipelineRun.create({ data: { id: run2, type: wf.type, status: 'PENDING' } });

      const ctx2 = await runPipeline(
        wf.steps,
        makeTestCtx({
          runId: run2,
          pipelineType: wf.type,
          metadata: { ...wf.metadata },
          actionType: wf.actionType,
          threshold: 0.32,
        }),
        { backoffBaseMs: 1 }
      );
      expect(ctx2.historicalErrorRate).toBeGreaterThan(firstRate);
    }
  });

  it('single-source guard: prisma.decision.create is only called inside shared/record-decision.ts', () => {
    const srcRoot = path.resolve(process.cwd(), 'src');
    const matches: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) {
          const content = fs.readFileSync(full, 'utf-8');
          if (/prisma\.decision\.create\s*\(/.test(content)) {
            matches.push(path.relative(srcRoot, full).replace(/\\/g, '/'));
          }
        }
      }
    };
    walk(srcRoot);

    expect(matches).toEqual(['pipelines/shared/record-decision.ts']);
  });
});

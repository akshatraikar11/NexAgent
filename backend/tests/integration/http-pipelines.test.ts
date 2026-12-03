import { describe, it, expect, afterAll, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma } from '../../src/db/client.js';
import { GitHubMCPConnector } from '../../src/mcp/github.connector.js';

describe('HTTP Route Integration: Stretch Pipelines via POST /pipelines/run', () => {
  const app = createApp();
  const testUserId = `test-http-user-${Date.now()}`;
  const authToken = jwt.sign(
    { userId: testUserId, email: 'operator@nexagent.test', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  const createdRunIds: string[] = [];

  afterAll(async () => {
    try {
      if (createdRunIds.length > 0) {
        await prisma.decision.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
        await prisma.stepLog.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
        await prisma.pipelineRun.deleteMany({ where: { id: { in: createdRunIds } } });
      }
    } catch (_) {}
  });

  it('Rejects unauthenticated POST /pipelines/run with 401', async () => {
    const res = await request(app)
      .post('/pipelines/run')
      .send({ pipelineType: 'CI_TRIAGE' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('UNAUTHORIZED');
  });

  it('Executes CI_TRIAGE via HTTP POST /pipelines/run and returns 202 with runId', async () => {
    const res = await request(app)
      .post('/pipelines/run')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        pipelineType: 'CI_TRIAGE',
        metadata: { ciRunId: 'RUN-1002' },
        actionType: 'status_change',
        threshold: 0.60,
      });

    expect(res.status).toBe(202);
    expect(res.body.runId).toBeDefined();
    expect(res.body.status).toBe('RUNNING');
    expect(res.body.pipelineType).toBe('CI_TRIAGE');
    createdRunIds.push(res.body.runId);

    // Verify polling GET /pipelines/:runId
    const getRes = await request(app)
      .get(`/pipelines/${res.body.runId}`)
      .set('Authorization', `Bearer ${authToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.id).toBe(res.body.runId);
    expect(getRes.body.type).toBe('CI_TRIAGE');
  });

  it('Executes BUILD_DEPLOY via HTTP POST /pipelines/run and returns 202 with runId', async () => {
    const res = await request(app)
      .post('/pipelines/run')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        pipelineType: 'BUILD_DEPLOY',
        metadata: { buildId: 'BUILD-501' },
        actionType: 'prod_deploy',
        threshold: 0.60,
      });

    expect(res.status).toBe(202);
    expect(res.body.runId).toBeDefined();
    expect(res.body.status).toBe('RUNNING');
    expect(res.body.pipelineType).toBe('BUILD_DEPLOY');
    createdRunIds.push(res.body.runId);

    const getRes = await request(app)
      .get(`/pipelines/${res.body.runId}`)
      .set('Authorization', `Bearer ${authToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.type).toBe('BUILD_DEPLOY');
  });

  it('Executes MERGEGATE via HTTP POST /pipelines/run and returns 202 with runId', async () => {
    const res = await request(app)
      .post('/pipelines/run')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        pipelineType: 'MERGEGATE',
        metadata: { prNumber: 101 },
        actionType: 'auto_merge_pr',
        threshold: 0.60,
      });

    expect(res.status).toBe(202);
    expect(res.body.runId).toBeDefined();
    expect(res.body.status).toBe('RUNNING');
    expect(res.body.pipelineType).toBe('MERGEGATE');
    createdRunIds.push(res.body.runId);

    const getRes = await request(app)
      .get(`/pipelines/${res.body.runId}`)
      .set('Authorization', `Bearer ${authToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.type).toBe('MERGEGATE');
  });

  it('Lists recent pipeline runs via GET /pipelines?type=... and resolves PR-FF-301 fixture by prNumber', async () => {
    const listRes = await request(app)
      .get('/pipelines?type=CI_TRIAGE&limit=5')
      .set('Authorization', `Bearer ${authToken}`);

    expect(listRes.status).toBe(200);
    expect(Array.isArray(listRes.body)).toBe(true);
    expect(listRes.body.some((r: { type: string }) => r.type === 'CI_TRIAGE')).toBe(true);

    const gh = new GitHubMCPConnector(true);
    const pr301 = await gh.getPR(301);
    expect(pr301.prNumber).toBe(301);
    expect(pr301.title).toContain('Stripe SDK');
    const diff301 = await gh.getDiff(301);
    expect(diff301).toContain('stripe-client.ts');
  });

  it('Accepts llmResponse on POST /pipelines/run for KB_SELF_LEARNING', async () => {
    const res = await request(app)
      .post('/pipelines/run')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        pipelineType: 'KB_SELF_LEARNING',
        llmResponse: 'Flush local DNS cache and restart RasMan VPN service.',
      });

    expect(res.status).toBe(202);
    expect(res.body.pipelineType).toBe('KB_SELF_LEARNING');
    createdRunIds.push(res.body.runId);
  });

  it('Rejects invalid repo parameter on GET /pipelines/live-feed/CI_TRIAGE with 400', async () => {
    const res = await request(app)
      .get('/pipelines/live-feed/CI_TRIAGE?repo=../bad')
      .set('Authorization', `Bearer ${authToken}`);

    expect(res.status).toBe(400);
    expect(String(res.body.message || '')).toMatch(/invalid github repository/i);
  });

  it('Returns normalized live/dataset items on GET /pipelines/live-feed/TICKET_TRIAGE & INCIDENT_RESPONSE', async () => {
    const ticketRes = await request(app)
      .get('/pipelines/live-feed/TICKET_TRIAGE')
      .set('Authorization', `Bearer ${authToken}`);

    expect(ticketRes.status).toBe(200);
    expect(ticketRes.body.pipelineType).toBe('TICKET_TRIAGE');
    expect(Array.isArray(ticketRes.body.items)).toBe(true);
    expect(ticketRes.body.items.length).toBeGreaterThan(0);
    expect(ticketRes.body.items[0]).toHaveProperty('key');
    expect(ticketRes.body.items[0]).toHaveProperty('title');
    expect(ticketRes.body.items[0]).toHaveProperty('category');

    const incRes = await request(app)
      .get('/pipelines/live-feed/INCIDENT_RESPONSE')
      .set('Authorization', `Bearer ${authToken}`);

    expect(incRes.status).toBe(200);
    expect(incRes.body.pipelineType).toBe('INCIDENT_RESPONSE');
    expect(Array.isArray(incRes.body.items)).toBe(true);
    expect(incRes.body.items.length).toBeGreaterThan(0);
    expect(incRes.body.items[0]).toHaveProperty('alertId');
    expect(incRes.body.items[0]).toHaveProperty('title');
    expect(incRes.body.items[0]).toHaveProperty('severity');
  }, 15_000);

  it('Evaluates MERGEGATE livePublicReadOnly item without calling GitHub write APIs', async () => {
    const mergeSpy = vi.spyOn(GitHubMCPConnector.prototype, 'mergePR');
    const reviewSpy = vi.spyOn(GitHubMCPConnector.prototype, 'requestReview');
    const commentSpy = vi.spyOn(GitHubMCPConnector.prototype, 'commentOnPR');

    try {
      const res = await request(app)
        .post('/pipelines/run')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          pipelineType: 'MERGEGATE',
          ticketTitle: 'MergeGate Live Public PR #5123',
          ticketDescription: 'Docs typo fix in readme',
          actionType: 'auto_merge_pr',
          threshold: 0.90,
          metadata: {
            prNumber: 5123,
            branch: 'docs/typo-fix',
            livePublicReadOnly: true,
            liveFeedItem: {
              prNumber: 5123,
              title: 'Docs typo fix in readme',
              author: 'oss-contributor',
              branch: 'docs/typo-fix',
              baseBranch: 'main',
              filesChanged: 1,
              additions: 2,
              deletions: 2,
              reviewsRequired: 1,
              ciStatus: 'success',
              riskLevel: 'low',
              touchedModules: ['README.md'],
              description: 'Fix typo in documentation example.',
              headSha: 'abc123def456',
              diffPreview: '--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-teh\n+the',
            },
          },
        });

      expect(res.status).toBe(202);
      const runId = res.body.runId as string;
      createdRunIds.push(runId);

      let finalRun: { status?: string; stepLogs?: Array<{ stepName: string; output?: Record<string, unknown> }> } = {};
      for (let i = 0; i < 60; i++) {
        const poll = await request(app)
          .get(`/pipelines/${runId}`)
          .set('Authorization', `Bearer ${authToken}`);
        finalRun = poll.body;
        if (finalRun.status === 'COMPLETED' || finalRun.status === 'FAILED') break;
        await new Promise((r) => setTimeout(r, 150));
      }

      expect(finalRun.status).toBe('COMPLETED');
      const prStep = finalRun.stepLogs?.find((s) => s.stepName === 'fetch_pr');
      expect(prStep?.output?.title).toBe('Docs typo fix in readme');
      const execStep = finalRun.stepLogs?.find((s) => s.stepName === 'execute_or_escalate');
      expect(['LIVE_PUBLIC_DRY_RUN_EVALUATED', 'SHADOW_MODE_EVALUATED']).toContain(execStep?.output?.action);
      expect(mergeSpy).not.toHaveBeenCalled();
      expect(reviewSpy).not.toHaveBeenCalled();
      expect(commentSpy).not.toHaveBeenCalled();
    } finally {
      mergeSpy.mockRestore();
      reviewSpy.mockRestore();
      commentSpy.mockRestore();
    }
  }, 15_000);
});

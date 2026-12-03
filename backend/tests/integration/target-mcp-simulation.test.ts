import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { INCIDENT_RESPONSE_STEPS } from '../../src/pipelines/incident-response.pipeline.js';
import { MERGEGATE_STEPS } from '../../src/pipelines/mergegate.pipeline.js';
import { TICKET_TRIAGE_STEPS } from '../../src/pipelines/ticket-triage.pipeline.js';
import { targetStateService } from '../../src/target-sandbox/target-state.service.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';

describe('Live ShopPulse Customer Target + @modelcontextprotocol/sdk Simulation', () => {
  const app = createApp();
  const originalEnv = { ...process.env };
  const adminToken = jwt.sign(
    { userId: 'target-sim-admin', email: 'admin@nexagent.ai', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  beforeEach(() => {
    targetStateService.resetAll();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    targetStateService.resetAll();
  });

  it('Lists real MCP tools over @modelcontextprotocol/sdk InMemoryTransport', async () => {
    const res = await request(app)
      .get('/target/mcp/tools')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.serverName).toBe('shoppulse-target-mcp-server');
    const names = (res.body.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain('target_drain_db_pool_and_restart');
    expect(names).toContain('target_merge_pr');
    expect(names).toContain('target_block_pr_conflict');
    expect(names).toContain('target_repair_portal_dns_and_close_ticket');
  });

  it('Breaks Customer Checkout (HTTP 503) and solves outage live via MCP even in shadow mode', async () => {
    process.env.EXECUTION_MODE = 'shadow';

    const injectRes = await request(app)
      .post('/target/inject')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ faultKey: 'OUTAGE_DB_POOL', autoTrigger: false });

    expect(injectRes.status).toBe(200);
    expect(injectRes.body.snapshot.siteHealth).toBe('OUTAGE_503');

    const failCheckout = await request(app)
      .post('/target/checkout')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ promoCode: 'SAVE10' });
    expect(failCheckout.status).toBe(503);

    const ctx = makeTestCtx({
      runId: `target-inc-${Date.now()}`,
      pipelineType: 'INCIDENT_RESPONSE',
      alertId: 'TARGET-INC-503',
      ticketTitle: 'ShopPulse Checkout API Down (HTTP 503) — DB Pool Exhausted',
      ticketDescription: 'PostgreSQL idle connections exhausted (100/100); draining idle pool restores traffic.',
      actionType: 'slack_notification',
      threshold: 0.70,
      metadata: { liveTarget: true },
    });

    const out = await runPipeline(INCIDENT_RESPONSE_STEPS, ctx, { backoffBaseMs: 1 });
    expect(out.decision).toBe('AUTO_RESOLVE');
    expect(out.stepResults['execute_or_escalate']).toMatchObject({
      action: 'MCP_TARGET_INCIDENT_RESOLVED',
      transport: 'MCP',
      mcpTool: 'target_drain_db_pool_and_restart',
    });

    const statusAfter = await request(app).get('/target/status?enforceHttp=1');
    expect(statusAfter.status).toBe(200);
    expect(statusAfter.body.siteHealth).toBe('HEALTHY');
    expect(statusAfter.body.mcpActionLog.length).toBeGreaterThanOrEqual(2);

    const okCheckout = await request(app)
      .post('/target/checkout')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ promoCode: 'SAVE10' });
    expect(okCheckout.status).toBe(200);
    expect(okCheckout.body.ok).toBe(true);
  });

  it('Blocks conflicted high-risk PR #404 and merges clean PR #403 via MCP tools', async () => {
    await request(app)
      .post('/target/inject')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ faultKey: 'PR_MERGE_CONFLICT', autoTrigger: false });

    const blockCtx = makeTestCtx({
      runId: `target-mg-block-${Date.now()}`,
      pipelineType: 'MERGEGATE',
      actionType: 'auto_merge_pr',
      metadata: { liveTarget: true, prNumber: 404 },
    });
    const blockedOut = await runPipeline(MERGEGATE_STEPS, blockCtx, { backoffBaseMs: 1 });
    expect(blockedOut.decision).toBe('ESCALATE');
    expect(blockedOut.stepResults['execute_or_escalate']).toMatchObject({
      action: 'MCP_TARGET_PR_BLOCKED',
      transport: 'MCP',
      mcpTool: 'target_block_pr_conflict',
    });

    await request(app)
      .post('/target/inject')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ faultKey: 'PR_CLEAN_DOCS', autoTrigger: false });

    const mergeCtx = makeTestCtx({
      runId: `target-mg-merge-${Date.now()}`,
      pipelineType: 'MERGEGATE',
      actionType: 'auto_merge_pr',
      threshold: 0.70,
      metadata: { liveTarget: true, prNumber: 403 },
    });
    const mergedOut = await runPipeline(MERGEGATE_STEPS, mergeCtx, { backoffBaseMs: 1 });
    expect(mergedOut.decision).toBe('AUTO_RESOLVE');
    expect(mergedOut.stepResults['execute_or_escalate']).toMatchObject({
      action: 'MCP_TARGET_PR_MERGED',
      transport: 'MCP',
      mcpTool: 'target_merge_pr',
    });

    const snap = targetStateService.getSnapshot();
    expect(snap.pullRequests.find((p) => p.prNumber === 404)?.status).toBe('BLOCKED');
    expect(snap.pullRequests.find((p) => p.prNumber === 403)?.status).toBe('MERGED');
    expect(snap.deployedRelease.version).toBe('v2.4.1');
  });

  it('Resolves live Customer Portal SSO/DNS ticket via MCP & restores authSso to UP', async () => {
    const injectRes = await request(app)
      .post('/target/inject')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ faultKey: 'TICKET_DNS_AUTH', autoTrigger: false });

    const ticketId = injectRes.body.targetRefId as string;
    expect(injectRes.body.snapshot.siteHealth).toBe('DEGRADED');

    const ctx = makeTestCtx({
      runId: `target-ticket-${Date.now()}`,
      pipelineType: 'TICKET_TRIAGE',
      externalTicketId: ticketId,
      ticketTitle: 'VPN & Customer SSO Portal Login Failing (DNS Cache Stale)',
      ticketDescription: 'Flushing DNS resolver cache restores login.',
      category: 'IT_SUPPORT',
      actionType: 'slack_notification',
      threshold: 0.70,
      metadata: { liveTarget: true, ticketId },
    });

    const out = await runPipeline(TICKET_TRIAGE_STEPS, ctx, { backoffBaseMs: 1 });
    expect(out.decision).toBe('AUTO_RESOLVE');
    expect(out.stepResults['execute_or_escalate']).toMatchObject({
      action: 'MCP_TARGET_TICKET_RESOLVED',
      transport: 'MCP',
      mcpTool: 'target_repair_portal_dns_and_close_ticket',
    });

    const snap = targetStateService.getSnapshot();
    expect(snap.siteHealth).toBe('HEALTHY');
    expect(snap.services.authSso.status).toBe('UP');
    expect(snap.tickets.find((t) => t.key === ticketId)?.status).toBe('RESOLVED');
  });

  it('Does not mark a billing ticket RESOLVED from an MCP comment', async () => {
    const injectRes = await request(app)
      .post('/target/inject')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ faultKey: 'TICKET_BILLING_DISPUTE', autoTrigger: false });

    const ticketId = injectRes.body.targetRefId as string;
    const ctx = makeTestCtx({
      runId: `target-bill-${Date.now()}`,
      pipelineType: 'TICKET_TRIAGE',
      externalTicketId: ticketId,
      ticketTitle: 'Double Charged $420 on Order #SP-9012',
      ticketDescription: 'Customer claims credit card was billed twice. Requires finance audit.',
      category: 'BILLING',
      actionType: 'jira_comment',
      threshold: 0.70,
      metadata: { liveTarget: true, ticketId, category: 'BILLING' },
    });

    const out = await runPipeline(TICKET_TRIAGE_STEPS, ctx, { backoffBaseMs: 1 });
    expect(out.decision).toBe('ESCALATE');
    const exec = out.stepResults['execute_or_escalate'] as { action?: string; mcpTool?: string };
    expect(exec.mcpTool).toBe('target_comment_ticket');
    expect(['MCP_TARGET_TICKET_HELD_NO_RUNBOOK', 'MCP_TARGET_TICKET_ESCALATED']).toContain(exec.action);

    const snap = targetStateService.getSnapshot();
    expect(snap.tickets.find((t) => t.key === ticketId)?.status).toBe('ESCALATED');
  });
});

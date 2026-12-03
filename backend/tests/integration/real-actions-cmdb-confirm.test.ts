import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma } from '../../src/db/client.js';
import {
  ALLOWED_REMEDIATION_ACTIONS,
  LocalServerExecutor,
  MockExecutor,
  selectRemediationPlaybook,
} from '../../src/agency/host-remediation.js';
import { assessCmdbBlastRadius, resetCmdbTopology } from '../../src/ccep/cmdb.js';
import { JiraMCPConnector } from '../../src/mcp/jira.connector.js';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { TICKET_TRIAGE_STEPS } from '../../src/pipelines/ticket-triage.pipeline.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';

describe('Multi-Playbook Auto-Remediation, CMDB Blast Radius, Jira Transition & Confirm Feedback Loop', () => {
  const app = createApp();
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  const adminToken = jwt.sign(
    { userId: 'real-act-admin', email: 'admin@nexagent.ai', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  beforeEach(() => {
    resetCmdbTopology();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    resetCmdbTopology();
  });

  it('selectRemediationPlaybook maps VPN, TLS, Disk/Cache, IAM, Service Health, and rejects non-runbooks', () => {
    expect(selectRemediationPlaybook('VPN Connection & DNS Cache Failure', 'RasMan degraded', 'IT_SUPPORT')).toBe(
      'NETWORK_DIAGNOSTIC_AND_REMEDIATION'
    );
    expect(selectRemediationPlaybook('SSL Certificate Expiry check on api.github.com', 'Verify X.509 valid_to', 'IT_SUPPORT')).toBe(
      'TLS_CERT_AND_CLOCK_CHECK'
    );
    expect(selectRemediationPlaybook('Disk temp cache full on workstation', 'Clean stale temp cache files', 'IT_SUPPORT')).toBe(
      'DISK_AND_CACHE_MAINTENANCE'
    );
    expect(selectRemediationPlaybook('Active Directory Account Locked Out', 'Reset user session token on Okta', 'IT_SUPPORT')).toBe(
      'IAM_SESSION_AND_ACCESS_REPAIR'
    );
    expect(selectRemediationPlaybook('Print Spooler high CPU', 'Service health check needed', 'IT_SUPPORT')).toBe(
      'SERVICE_HEALTH_AND_RESTART'
    );
    expect(selectRemediationPlaybook('Double Charged Billing Dispute', 'Customer requests $400 refund', 'BILLING')).toBeNull();
  });

  it('MockExecutor executes distinct verified telemetry for all 9 allowlisted playbooks', async () => {
    const mockExec = new MockExecutor();
    for (const action of ALLOWED_REMEDIATION_ACTIONS) {
      const res = await mockExec.run(action, 'test-target');
      expect(res.executed).toBe(true);
      expect(res.verificationPassed).toBe(true);
      expect(res.actionsTaken.length).toBeGreaterThan(0);
      expect(res.commandLogs.length).toBeGreaterThan(0);
    }
  });

  it('LocalServerExecutor runs real Disk & Cache Maintenance and Service Health checks safely', async () => {
    const localExec = new LocalServerExecutor();
    const staleFile = path.join(os.tmpdir(), `nexagent-tmp-test-${Date.now()}.log`);
    fs.writeFileSync(staleFile, 'stale-log', 'utf8');
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(staleFile, oldTime, oldTime);

    try {
      const diskRes = await localExec.run('DISK_AND_CACHE_MAINTENANCE', 'workstation');
      expect(diskRes.executed).toBe(true);
      expect(diskRes.verificationPassed).toBe(true);
      expect(fs.existsSync(staleFile)).toBe(false);

      const svcRes = await localExec.run('SERVICE_HEALTH_AND_RESTART', 'workstation');
      expect(svcRes.executed).toBe(true);
      expect(svcRes.commandLogs.length).toBeGreaterThan(0);
    } finally {
      if (fs.existsSync(staleFile)) fs.unlinkSync(staleFile);
    }
  });

  it('assessCmdbBlastRadius distinguishes CRITICAL_CORE DB dependencies from isolated EDGE fixes', () => {
    const dbImpact = assessCmdbBlastRadius(
      'Core PostgreSQL Primary lock timeout impacting RDS primary',
      'INFRASTRUCTURE'
    );
    expect(dbImpact.tier).toBe('CRITICAL_CORE');
    expect(dbImpact.downstreamServices).toContain('checkout-api');
    expect(dbImpact.downstreamServices).toContain('storefront-web');
    expect(dbImpact.reversibilityFloor).toBeGreaterThanOrEqual(0.8);
    expect(dbImpact.safeForAutoRemediation).toBe(false);

    const diskImpact = assessCmdbBlastRadius('Clean stale disk cache on local laptop', 'IT_SUPPORT');
    expect(diskImpact.tier).toBe('EDGE');
    expect(diskImpact.downstreamServices).toHaveLength(0);
    expect(diskImpact.safeForAutoRemediation).toBe(true);
  });

  it('GET /settings/connectors and GET /settings/cmdb return live readiness & dependency topology', async () => {
    const connRes = await request(app)
      .get('/settings/connectors')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(connRes.status).toBe(200);
    expect(Array.isArray(connRes.body.connectors)).toBe(true);
    expect((connRes.body.connectors as Array<{ id: string }>).some((c) => c.id === 'jira')).toBe(true);
    expect((connRes.body.connectors as Array<{ id: string }>).some((c) => c.id === 'host_executor')).toBe(true);

    const cmdbRes = await request(app)
      .get('/settings/cmdb')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cmdbRes.status).toBe(200);
    expect(Array.isArray(cmdbRes.body.nodes)).toBe(true);
    expect((cmdbRes.body.nodes as Array<{ id: string }>).some((n) => n.id === 'postgres-primary')).toBe(true);
  });

  it('JiraMCPConnector.transitionIssue queries /transitions and applies Done transition in live HTTP mode', async () => {
    process.env.MOCK_MODE = 'false';
    process.env.JIRA_BASE_URL = 'https://example-jira.atlassian.net';
    process.env.JIRA_EMAIL = 'bot@example.com';
    process.env.JIRA_API_TOKEN = 'fake-test-token';

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/transitions') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ transitions: [{ id: '31', name: 'Done', to: { name: 'Done' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/transitions') && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ transition: { id: '31' } });
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const connector = new JiraMCPConnector();
    const res = await connector.transitionIssue('SCRUM-5', 'Done');
    expect(res.success).toBe(true);
    expect(res.mode).toBe('real');
    expect(res.transitionedTo).toBe('Done');
    expect(res.transitionId).toBe('31');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('runner bypasses shadow interception when metadata.executeActions=true and runs Disk playbook', async () => {
    process.env.EXECUTION_MODE = 'shadow';
    process.env.MOCK_MODE = 'true';
    process.env.REMEDIATION_EXECUTOR = 'mock';

    const ctx = makeTestCtx({
      runId: `exec-act-${Date.now()}`,
      pipelineType: 'TICKET_TRIAGE',
      externalTicketId: 'JIRA-DISK-99',
      ticketTitle: 'Disk temp cache full on workstation host',
      ticketDescription: 'Clean stale temp cache files and verify disk space headroom.',
      actionType: 'jira_comment',
      threshold: 0.70,
      metadata: { category: 'IT_SUPPORT', executeActions: true },
    });

    const out = await runPipeline(TICKET_TRIAGE_STEPS, ctx, { backoffBaseMs: 1 });
    expect(out.decision).toBe('AUTO_RESOLVE');
    const execStep = out.stepResults['execute_or_escalate'] as Record<string, unknown>;
    expect(execStep.action).toBe('AUTO_RESOLVE_EXECUTED');
    expect(execStep.playbook).toBe('DISK_AND_CACHE_MAINTENANCE');
    expect(execStep.verifiedMutation).toBe(true);
    expect((execStep.jiraTransitionResult as { transitionedTo?: string })?.transitionedTo).toBe('Done');
  });

  it('POST /decisions/:id/confirm handles unresolved feedback by creating HumanOverride, bumping category error rate, and reopening ticket', async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const cat = await prisma.category.create({
      data: { name: `TEST_CONFIRM_${suffix}`, description: 'Confirm loop test category' },
    });
    const ticket = await prisma.ticket.create({
      data: {
        externalId: `CONFIRM-${suffix}`,
        title: 'Test confirmation ticket',
        description: 'Testing fix feedback loop',
        categoryId: cat.id,
        status: 'RESOLVED',
      },
    });
    const pipelineRun = await prisma.pipelineRun.create({
      data: {
        type: 'TICKET_TRIAGE',
        status: 'COMPLETED',
        context: { categoryId: cat.id, category: cat.name },
      },
    });
    const decisionFail = await prisma.decision.create({
      data: {
        ticketId: ticket.id,
        categoryId: cat.id,
        pipelineRunId: pipelineRun.id,
        ccepScore: 0.14,
        threshold: 0.32,
        decision: 'AUTO_RESOLVE',
        modelConfidence: 0.92,
        dualModelAgreed: true,
        historicalErrorRate: 0.0,
        guardrailFlagsCount: 0,
        normalizedGuardrailScore: 0,
        actionReversibilityWeight: 0.15,
        signalBreakdown: {},
      },
    });
    const decisionPass = await prisma.decision.create({
      data: {
        ticketId: ticket.id,
        categoryId: cat.id,
        pipelineRunId: pipelineRun.id,
        ccepScore: 0.12,
        threshold: 0.32,
        decision: 'AUTO_RESOLVE',
        modelConfidence: 0.95,
        dualModelAgreed: true,
        historicalErrorRate: 0.0,
        guardrailFlagsCount: 0,
        normalizedGuardrailScore: 0,
        actionReversibilityWeight: 0.15,
        signalBreakdown: {},
      },
    });

    try {
      const failRes = await request(app)
        .post(`/decisions/${decisionFail.id}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ resolved: false, note: 'Issue persisted after host check' });

      expect(failRes.status).toBe(200);
      expect(failRes.body.resolved).toBe(false);
      expect(failRes.body.overrideCreated).toBe(true);
      expect(failRes.body.ticketStatus).toBe('ESCALATED');

      const [updatedCat, updatedTicket, overrideRow] = await Promise.all([
        prisma.category.findUnique({ where: { id: cat.id } }),
        prisma.ticket.findUnique({ where: { id: ticket.id } }),
        prisma.humanOverride.findUnique({ where: { decisionId: decisionFail.id } }),
      ]);
      expect(updatedCat?.overrideCount).toBe(1);
      expect(updatedTicket?.status).toBe('ESCALATED');
      expect(overrideRow?.originalDecision).toBe('AUTO_RESOLVE');
      expect(overrideRow?.overriddenDecision).toBe('ESCALATE');

      const passRes = await request(app)
        .post(`/decisions/${decisionPass.id}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ resolved: true, note: 'Confirmed fixed!' });

      expect(passRes.status).toBe(200);
      expect(passRes.body.resolved).toBe(true);
      expect(passRes.body.overrideCreated).toBe(false);
      expect(passRes.body.ticketStatus).toBe('RESOLVED');
    } finally {
      await prisma.auditLog.deleteMany({
        where: { OR: [{ ticketId: ticket.id }, { entityId: { in: [decisionFail.id, decisionPass.id] } }] },
      }).catch(() => {});
      await prisma.humanOverride.deleteMany({
        where: { decisionId: { in: [decisionFail.id, decisionPass.id] } },
      }).catch(() => {});
      await prisma.decision.deleteMany({ where: { id: { in: [decisionFail.id, decisionPass.id] } } }).catch(() => {});
      await prisma.pipelineRun.delete({ where: { id: pipelineRun.id } }).catch(() => {});
      await prisma.ticket.delete({ where: { id: ticket.id } }).catch(() => {});
      await prisma.category.delete({ where: { id: cat.id } }).catch(() => {});
    }
  });
});

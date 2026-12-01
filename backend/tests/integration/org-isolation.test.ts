import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma, isDatabaseConnected } from '../../src/db/client.js';

/**
 * B1 — Multi-Tenancy Isolation Suite
 *
 * Proves cross-tenant isolation on the org-scoped surfaces:
 *   - GET /tickets and GET /tickets/:id
 *   - GET /decisions
 *   - GET /pipelines/:runId
 *   - POST /decisions/:id/override
 *
 * Strategy: create two orgs with members, seed org-scoped rows, then assert
 * org B never sees org A's resources (404/empty) and org A sees its own.
 * Legacy tokens (no orgId) remain unscoped (single-tenant compatibility).
 */
describe('B1 — Multi-Tenant Org Isolation', () => {
  const app = createApp();

  let orgAId = '';
  let orgBId = '';
  let catAId = '';
  let ticketAId = '';
  let runAId = '';
  let decisionAId = '';
  const createdTicketIds: string[] = [];
  const createdRunIds: string[] = [];
  const createdDecisionIds: string[] = [];
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  const tokenFor = (orgId: string | undefined, role = 'ADMIN') =>
    jwt.sign(
      orgId
        ? { userId: `user-${orgId ?? 'x'}-${role}`, email: `u-${orgId?.slice(0, 8)}@t.test`, role, orgId }
        : { userId: `legacy-${role}-${Math.random().toString(36).slice(2)}`, email: 'legacy@t.test', role },
      config.jwtSecret,
      { expiresIn: '1h' }
    );

  const tokenA = () => tokenFor(orgAId);
  const tokenB = () => tokenFor(orgBId);

  beforeAll(async () => {
    if (!(await isDatabaseConnected())) return;

    const orgA = await prisma.organization.create({ data: { name: 'Org A Test', slug: `org-a-${Date.now()}` } });
    const orgB = await prisma.organization.create({ data: { name: 'Org B Test', slug: `org-b-${Date.now()}` } });
    orgAId = orgA.id;
    orgBId = orgB.id;
    createdOrgIds.push(orgAId, orgBId);

    const catA = await prisma.category.create({
      data: { name: `ISO-A-${Date.now()}`, description: 'isolation test', orgId: orgAId },
    });
    catAId = catA.id;

    const ticketA = await prisma.ticket.create({
      data: {
        externalId: `ISO-T-${Date.now()}`,
        title: 'Org A ticket',
        description: 'org-scoped',
        categoryId: catAId,
        orgId: orgAId,
        metadata: { createdBy: `user-${orgAId}-ADMIN` },
      },
    });
    ticketAId = ticketA.id;
    createdTicketIds.push(ticketAId);

    const runA = await prisma.pipelineRun.create({
      data: { type: 'TICKET_TRIAGE', status: 'COMPLETED', orgId: orgAId, context: {} },
    });
    runAId = runA.id;
    createdRunIds.push(runAId);

    const decisionA = await prisma.decision.create({
      data: {
        pipelineRunId: runAId,
        ticketId: ticketAId,
        categoryId: catAId,
        orgId: orgAId,
        ccepScore: 0.2,
        threshold: 0.32,
        decision: 'AUTO_RESOLVE',
        modelConfidence: 0.9,
        historicalErrorRate: 0.1,
        signalBreakdown: {},
      },
    });
    decisionAId = decisionA.id;
    createdDecisionIds.push(decisionAId);
  });

  afterAll(async () => {
    if (!(await isDatabaseConnected())) return;
    try {
      if (createdDecisionIds.length) {
        await prisma.humanOverride.deleteMany({ where: { decisionId: { in: createdDecisionIds } } });
        await prisma.decision.deleteMany({ where: { id: { in: createdDecisionIds } } });
      }
      if (createdRunIds.length) {
        await prisma.stepLog.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
        await prisma.pipelineRun.deleteMany({ where: { id: { in: createdRunIds } } });
      }
      if (createdTicketIds.length) {
        await prisma.ticketSLA.deleteMany({ where: { ticketId: { in: createdTicketIds } } });
        await prisma.ticket.deleteMany({ where: { id: { in: createdTicketIds } } });
      }
      if (catAId) await prisma.category.deleteMany({ where: { id: catAId } });
      if (createdOrgIds.length) {
        await prisma.membership.deleteMany({ where: { orgId: { in: createdOrgIds } } });
        await prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } });
      }
      if (createdUserIds.length) await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    } catch {
      // best-effort cleanup
    }
  });

  it('GET /tickets/:id returns 404 for org B member on org A ticket', async () => {
    if (!orgBId) return;
    const res = await request(app).get(`/tickets/${ticketAId}`).set('Authorization', `Bearer ${tokenB()}`);
    expect(res.status).toBe(404);
  });

  it('GET /tickets/:id returns 200 for org A member on own ticket', async () => {
    if (!orgAId) return;
    const res = await request(app).get(`/tickets/${ticketAId}`).set('Authorization', `Bearer ${tokenA()}`);
    expect(res.status).toBe(200);
    expect(res.body.orgId).toBe(orgAId);
  });

  it('GET /tickets list never leaks org A rows to org B', async () => {
    if (!orgBId) return;
    const res = await request(app).get('/tickets').set('Authorization', `Bearer ${tokenB()}`);
    expect(res.status).toBe(200);
    const ids = (res.body as Array<{ id: string; orgId?: string }>).map((t) => t.id);
    expect(ids).not.toContain(ticketAId);
    // every returned row must be org B's (or nothing at all)
    for (const t of res.body as Array<{ orgId?: string }>) {
      expect(t.orgId === orgBId || t.orgId === undefined).toBe(true);
    }
  });

  it('GET /decisions list never leaks org A rows to org B', async () => {
    if (!orgBId) return;
    const res = await request(app).get('/decisions').set('Authorization', `Bearer ${tokenB()}`);
    expect(res.status).toBe(200);
    const data = res.body.data as Array<{ id: string; orgId?: string }>;
    expect(data.map((d) => d.id)).not.toContain(decisionAId);
    for (const d of data) {
      expect(d.orgId === orgBId || d.orgId === undefined).toBe(true);
    }
  });

  it('GET /decisions shows org A decision to org A member', async () => {
    if (!orgAId) return;
    const res = await request(app).get('/decisions').set('Authorization', `Bearer ${tokenA()}`);
    expect(res.status).toBe(200);
    const data = res.body.data as Array<{ id: string }>;
    expect(data.map((d) => d.id)).toContain(decisionAId);
  });

  it('GET /pipelines/:runId returns 404 for org B on org A run', async () => {
    if (!orgBId) return;
    const res = await request(app).get(`/pipelines/${runAId}`).set('Authorization', `Bearer ${tokenB()}`);
    expect(res.status).toBe(404);
  });

  it('GET /pipelines/:runId returns 200 for org A member', async () => {
    if (!orgAId) return;
    const res = await request(app).get(`/pipelines/${runAId}`).set('Authorization', `Bearer ${tokenA()}`);
    expect(res.status).toBe(200);
  });

  it('POST /decisions/:id/override returns 404 for org B on org A decision', async () => {
    if (!orgBId) return;
    const res = await request(app)
      .post(`/decisions/${decisionAId}/override`)
      .set('Authorization', `Bearer ${tokenB()}`)
      .send({ overriddenDecision: 'ESCALATE', reason: 'cross-tenant attempt' });
    expect(res.status).toBe(404);
  });

  it('POST /orgs creates an org and returns org-scoped token; duplicate slug rejected', async () => {
    if (!(await isDatabaseConnected())) return;

    // Provision a real user + admin token for org creation
    const email = `org-creator-${Date.now()}@nexagent.test`;
    const bcrypt = (await import('bcryptjs')).default;
    const user = await prisma.user.create({
      data: { email, name: 'Org Creator', passwordHash: await bcrypt.hash('Test1234!pass', 10), role: 'OPERATOR' },
    });
    createdUserIds.push(user.id);
    const creatorToken = jwt.sign(
      { userId: user.id, email: user.email, role: 'OPERATOR' },
      config.jwtSecret,
      { expiresIn: '1h' }
    );

    const created = await request(app)
      .post('/orgs')
      .set('Authorization', `Bearer ${creatorToken}`)
      .send({ name: 'Isolation Created Org', slug: `iso-created-${Date.now()}` });
    expect(created.status).toBe(201);
    expect(created.body.id).toBeDefined();
    expect(created.body.role).toBe('OWNER');
    expect(created.body.token).toBeDefined();
    createdOrgIds.push(created.body.id);

    // Creator is now a member
    const membership = await prisma.membership.findUnique({
      where: { userId_orgId: { userId: user.id, orgId: created.body.id } },
    });
    expect(membership?.role).toBe('OWNER');

    // Duplicate slug -> 409 (reuse the slug from the org just created)
    const dup = await request(app)
      .post('/orgs')
      .set('Authorization', `Bearer ${creatorToken}`)
      .send({ name: 'Dup', slug: created.body.slug });
    expect(dup.status).toBe(409);

    // GET /orgs lists membership
    const list = await request(app).get('/orgs').set('Authorization', `Bearer ${creatorToken}`);
    expect(list.status).toBe(200);
    expect((list.body as Array<{ id: string }>).some((o) => o.id === created.body.id)).toBe(true);
  });

  it('legacy unscoped tokens still see unscoped data (single-tenant compatibility)', async () => {
    if (!(await isDatabaseConnected())) return;
    // Legacy token (no orgId) hitting tickets list: must not error
    const res = await request(app).get('/tickets').set('Authorization', `Bearer ${tokenFor(undefined)}`);
    expect(res.status).toBe(200);
  });
});

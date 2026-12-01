import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma, isDatabaseConnected } from '../../src/db/client.js';

describe('Phase 6 — Honest Frontend Grep Guards & SLA Policy Persistence', () => {
  const app = createApp();

  const adminToken = jwt.sign(
    { userId: 'phase6-admin', email: 'phase6-admin@nexagent.test', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );
  const opToken = jwt.sign(
    { userId: 'phase6-op', email: 'phase6-op@nexagent.test', role: 'OPERATOR' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  const frontendDir = path.resolve(__dirname, '..', '..', '..', 'frontend');

  describe('Frontend literal & honesty grep guards', () => {
    it('removes all hardcoded fake metrics, connectors, actions, and CDN scripts from Overview & Hero', () => {
      const pageTsx = fs.readFileSync(path.join(frontendDir, 'app', 'page.tsx'), 'utf-8');
      const heroTsx = fs.readFileSync(path.join(frontendDir, 'components', 'HeroSplineSection.tsx'), 'utf-8');
      const splineTsx = fs.readFileSync(path.join(frontendDir, 'components', 'ui', 'spline-scene.tsx'), 'utf-8');

      const banned = [
        '4,129', '4129', '94.2%', '0.884', '1.4m', '42m', '-78%',
        'Datadog', 'Auto Rollback', 'Pod Restart',
        'correlats', 'prod.spline.design', 'unpkg.com',
        '#8931', '#8929', '#8928', '0.812',
      ];

      for (const token of banned) {
        expect(pageTsx, `page.tsx must not contain ${token}`).not.toContain(token);
        expect(heroTsx, `HeroSplineSection.tsx must not contain ${token}`).not.toContain(token);
      }
      expect(splineTsx).not.toContain('unpkg.com');
      expect(splineTsx).not.toContain('prod.spline.design');

      // Real sources, real actions, and empty-state CTA must be present
      expect(pageTsx).toContain('Run first pipeline');
      for (const src of ['Jira', 'Slack', 'GitHub', 'Sentry', 'PagerDuty', 'MCP']) {
        expect(pageTsx).toContain(src);
      }
      for (const act of ['Jira comment', 'Slack post', 'Retry CI', 'Retry build', 'Squash-merge', 'Host diagnostics / DNS flush']) {
        expect(pageTsx).toContain(act);
      }
    });

    it('replaces fake Sidebar/Header indicators with live /health bindings and cleans onboarding', () => {
      const sidebar = fs.readFileSync(path.join(frontendDir, 'components', 'Sidebar.tsx'), 'utf-8');
      expect(sidebar).not.toContain('SENTINEL ONLINE');
      expect(sidebar).not.toContain('99.98%');
      expect(sidebar).toContain('api.health()');

      const header = fs.readFileSync(path.join(frontendDir, 'components', 'Header.tsx'), 'utf-8');
      expect(header).not.toContain('http://localhost:3001/health');
      expect(header).toContain('api.health()');
      expect(header).toContain('MOCK');
      expect(header).toContain('SHADOW');
      expect(header).toContain('AUTO');

      const onboarding = fs.readFileSync(path.join(frontendDir, 'app', 'onboarding', 'page.tsx'), 'utf-8');
      expect(onboarding).not.toContain('0.34');
      expect(onboarding).not.toContain('155 labeled scenarios');
      expect(onboarding).not.toContain('155 scenarios');
      expect(onboarding).not.toContain('auto_merge_pr: 0.9');
      expect(onboarding).toContain('api.settings.get()');
      expect(onboarding).toContain('api.sla.updatePolicy');
    });

    it('contains zero personal repo/tenant identifiers or legacy 0.34 fallback across frontend/app & components', () => {
      const scanDirs = [path.join(frontendDir, 'app'), path.join(frontendDir, 'components')];
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) files.push(full);
        }
      };
      for (const d of scanDirs) walk(d);

      for (const file of files) {
        const content = fs.readFileSync(file, 'utf-8');
        expect(content, `${file} should not contain akshatraikar11`).not.toContain('akshatraikar11');
        expect(content, `${file} should not contain 0.34 fallback`).not.toContain('0.34');
      }
    });
  });

  describe('PUT /sla/policy persistence', () => {
    let originalPolicies: Array<{ priority: string; slaHours: number; description: string | null }> = [];
    const createdTicketIds: string[] = [];
    let tempCatId: string | null = null;

    beforeEach(async () => {
      if (await isDatabaseConnected()) {
        originalPolicies = await prisma.sLAPolicy.findMany();
      }
    });

    afterEach(async () => {
      if (await isDatabaseConnected()) {
        if (createdTicketIds.length > 0) {
          await prisma.ticketSLA.deleteMany({ where: { ticketId: { in: createdTicketIds } } }).catch(() => {});
          await prisma.ticket.deleteMany({ where: { id: { in: createdTicketIds } } }).catch(() => {});
          createdTicketIds.length = 0;
        }
        if (tempCatId) {
          await prisma.category.delete({ where: { id: tempCatId } }).catch(() => {});
          tempCatId = null;
        }
        await prisma.sLAPolicy.deleteMany({
          where: { priority: { in: ['P1', 'P2', 'P3', 'P4', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] } },
        }).catch(() => {});
        for (const orig of originalPolicies) {
          await prisma.sLAPolicy.upsert({
            where: { priority: orig.priority },
            update: { slaHours: orig.slaHours, description: orig.description },
            create: { priority: orig.priority, slaHours: orig.slaHours, description: orig.description },
          }).catch(() => {});
        }
      }
    });

    it('rejects non-ADMIN callers with 403 and persists P1..P4 SLA hours via ADMIN', async () => {
      const opRes = await request(app)
        .put('/sla/policy')
        .set('Authorization', `Bearer ${opToken}`)
        .send({ P1: 2, P2: 6, P3: 12, P4: 48 });
      expect(opRes.status).toBe(403);

      if (!(await isDatabaseConnected())) return;

      const putRes = await request(app)
        .put('/sla/policy')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ P1: 2, P2: 6, P3: 12, P4: 48 });
      expect(putRes.status).toBe(200);
      expect(Array.isArray(putRes.body)).toBe(true);
      const p1Row = (putRes.body as Array<{ priority: string; slaHours: number }>).find((r) => r.priority === 'P1');
      expect(p1Row?.slaHours).toBe(2);

      // Verify a new CRITICAL/P1 ticket picks up updated slaHours=2
      const cat = await prisma.category.create({ data: { name: `Phase6-SLA-${Date.now()}` } });
      tempCatId = cat.id;

      const ticketRes = await request(app)
        .post('/tickets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          externalId: `P6-SLA-${Date.now()}`,
          title: 'SLA persistence verification ticket',
          description: 'Checking custom P1 SLA hours persist from onboarding',
          categoryId: cat.id,
          priority: 'CRITICAL',
          source: 'JIRA',
        });
      expect(ticketRes.status).toBe(201);
      createdTicketIds.push(ticketRes.body.id);

      const slaRow = await prisma.ticketSLA.findUnique({ where: { ticketId: ticketRes.body.id } });
      expect(slaRow?.slaHours).toBe(2);
    });
  });
});

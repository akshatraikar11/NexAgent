import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { getExecutionMode } from '../../src/ccep/types.js';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { TICKET_TRIAGE_STEPS } from '../../src/pipelines/ticket-triage.pipeline.js';
import { PipelineContext } from '../../src/orchestrator/types.js';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma } from '../../src/db/client.js';

describe('Task 8: Shadow Execution Mode & Agreement Rate Telemetry', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('getExecutionMode() resolution rules', () => {
    it('defaults to auto when MOCK_MODE=true', () => {
      delete process.env.EXECUTION_MODE;
      process.env.MOCK_MODE = 'true';
      expect(getExecutionMode(process.env)).toBe('auto');
    });

    it('defaults to shadow when MOCK_MODE=false or unset', () => {
      delete process.env.EXECUTION_MODE;
      process.env.MOCK_MODE = 'false';
      expect(getExecutionMode(process.env)).toBe('shadow');
    });

    it('respects explicit EXECUTION_MODE env override', () => {
      process.env.EXECUTION_MODE = 'shadow';
      expect(getExecutionMode(process.env)).toBe('shadow');

      process.env.EXECUTION_MODE = 'auto';
      expect(getExecutionMode(process.env)).toBe('auto');
    });

    it('rejects assist and unknown EXECUTION_MODE outside test env, and falls back to default in test env', () => {
      expect(() =>
        getExecutionMode({ NODE_ENV: 'development', MOCK_MODE: 'true', EXECUTION_MODE: 'assist' })
      ).toThrow(/Invalid EXECUTION_MODE/);

      expect(() =>
        getExecutionMode({ NODE_ENV: 'production', MOCK_MODE: 'false', EXECUTION_MODE: 'invalid' })
      ).toThrow(/Invalid EXECUTION_MODE/);

      expect(
        getExecutionMode({ NODE_ENV: 'test', MOCK_MODE: 'true', EXECUTION_MODE: 'assist' })
      ).toBe('auto');

      expect(
        getExecutionMode({ NODE_ENV: 'test', MOCK_MODE: 'false', EXECUTION_MODE: 'assist' })
      ).toBe('shadow');
    });
  });

  describe('Shadow mode execution and zero-side-effects guarantee', () => {
    it('computes CCEP decision but makes ZERO external side effects in shadow mode', async () => {
      process.env.EXECUTION_MODE = 'shadow';
      process.env.MOCK_MODE = 'true';

      const context: PipelineContext = {
        runId: `shadow-run-${Date.now()}`,
        ticketId: 'JIRA-101',
        externalTicketId: 'JIRA-101',
        ticketTitle: 'VPN Access Password Reset Request',
        ticketDescription: 'User locked out of corporate VPN',
        category: 'ACCESS',
        actionType: 'jira_comment',
        kbMatches: [],
        llmResponse: 'Reset VPN password in portal',
        geminiConfidence: 0.9,
        groqConfidence: 0.9,
        cosineSimilarity: 0.95,
        modelConfidence: 0.9,
        dualModelAgreed: true,
        guardrailFlags: [],
        guardrailFlagCount: 0,
        normalizedGuardrailScore: 0,
        historicalErrorRate: 0.05,
        actionReversibilityWeight: 0.3,
        ccepScore: 0.15,
        threshold: 0.32,
        decision: 'PENDING',
        stepResults: {},
        metadata: {},
      };

      const finalContext = await runPipeline(TICKET_TRIAGE_STEPS, context, { backoffBaseMs: 1 });

      // In shadow mode: decision is computed by CCEP
      expect(finalContext.decision).toBe('AUTO_RESOLVE');
      expect(finalContext.metadata['shadowMode']).toBe(true);
      expect(finalContext.metadata['shadowOutcome']).toBe('AUTO_RESOLVE');

      const executeResult = finalContext.stepResults['execute_or_escalate'] as any;
      expect(executeResult).toBeDefined();
      expect(executeResult.action).toBe('SHADOW_MODE_EVALUATED');
      expect(executeResult.bypassedSideEffects).toBe(true);
    });

    it('auto mode executes normal side-effects', async () => {
      process.env.EXECUTION_MODE = 'auto';
      process.env.MOCK_MODE = 'true';

      const context: PipelineContext = {
        runId: `auto-run-${Date.now()}`,
        ticketId: 'JIRA-101',
        externalTicketId: 'JIRA-101',
        ticketTitle: 'VPN Access Password Reset Request',
        ticketDescription: 'User locked out of corporate VPN',
        category: 'ACCESS',
        actionType: 'jira_comment',
        kbMatches: [],
        llmResponse: 'Reset VPN password in portal',
        geminiConfidence: 0.9,
        groqConfidence: 0.9,
        cosineSimilarity: 0.95,
        modelConfidence: 0.9,
        dualModelAgreed: true,
        guardrailFlags: [],
        guardrailFlagCount: 0,
        normalizedGuardrailScore: 0,
        historicalErrorRate: 0.05,
        actionReversibilityWeight: 0.3,
        ccepScore: 0.15,
        threshold: 0.32,
        decision: 'PENDING',
        stepResults: {},
        metadata: {},
      };

      const finalContext = await runPipeline(TICKET_TRIAGE_STEPS, context, { backoffBaseMs: 1 });
      const executeResult = finalContext.stepResults['execute_or_escalate'] as any;
      expect(executeResult).toBeDefined();
      expect(executeResult.action).not.toBe('SHADOW_MODE_EVALUATED');
    });
  });

  describe('Shadow Agreement Telemetry Endpoint', () => {
    const app = createApp();
    const token = jwt.sign(
      { userId: 'admin-1', email: 'admin@nexagent.ai', role: 'ADMIN' },
      config.jwtSecret,
      { expiresIn: '1h' }
    );

    it('returns hasData: false gracefully when no shadow decisions exist', async () => {
      vi.spyOn(prisma.decision, 'findMany').mockResolvedValueOnce([] as any);

      const res = await request(app)
        .get('/analytics/shadow-agreement')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.hasData).toBe(false);
      expect(res.body.agreementRate).toBeNull();
      expect(res.body.totalShadowDecisions).toBe(0);
      expect(res.body.message).toContain('No shadow mode decisions recorded yet');
    });

    it('calculates agreement rate accurately when shadow decisions exist', async () => {
      const mockShadowDecisions = [
        {
          id: 'dec-1',
          shadowOutcome: 'AUTO_RESOLVE',
          decision: 'AUTO_RESOLVE',
          humanOverrides: [], // No override -> human agreed
        },
        {
          id: 'dec-2',
          shadowOutcome: 'ESCALATE',
          decision: 'ESCALATE',
          humanOverrides: [
            {
              originalDecision: 'ESCALATE',
              overriddenDecision: 'AUTO_RESOLVE', // Disagreed
            },
          ],
        },
        {
          id: 'dec-3',
          shadowOutcome: 'AUTO_RESOLVE',
          decision: 'AUTO_RESOLVE',
          humanOverrides: [
            {
              originalDecision: 'AUTO_RESOLVE',
              overriddenDecision: 'AUTO_RESOLVE', // Agreed
            },
          ],
        },
        {
          id: 'dec-4',
          shadowOutcome: 'ESCALATE',
          decision: 'ESCALATE',
          humanOverrides: [], // Agreed
        },
      ];

      vi.spyOn(prisma.decision, 'findMany').mockResolvedValueOnce(mockShadowDecisions as any);

      const res = await request(app)
        .get('/analytics/shadow-agreement')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.hasData).toBe(true);
      expect(res.body.totalShadowDecisions).toBe(4);
      expect(res.body.agreedCount).toBe(3); // 3 out of 4
      expect(res.body.agreementRate).toBe(75.0);
    });
  });
});


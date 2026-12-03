import { Step, PipelineContext } from '../orchestrator/types.js';
import { chromaKBClient } from '../chromadb/client.js';
import { prisma } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';

export const KB_SELF_LEARNING_STEPS: Step[] = [
  {
    name: 'extract_solution',
    tool: 'jira_mcp',
    action: 'extract_resolution',
    maxRetries: 3,
    dependsOn: [],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      let ticketId = ctx.ticketId || 'JIRA-101';
      let solutionText = ctx.llmResponse?.trim() || '';
      const sourceRunId = typeof ctx.metadata?.['sourceRunId'] === 'string'
        ? ctx.metadata['sourceRunId'].trim()
        : undefined;

      if (!solutionText && sourceRunId) {
        try {
          const sourceRun = await prisma.pipelineRun.findUnique({
            where: { id: sourceRunId },
            include: { decisions: { include: { humanOverrides: true }, take: 1, orderBy: { createdAt: 'desc' } } },
          });
          if (sourceRun && (!ctx.metadata?.orgId || !sourceRun.orgId || sourceRun.orgId === ctx.metadata.orgId)) {
            const runCtx = (sourceRun.context as Record<string, unknown>) || {};
            if (typeof runCtx.llmResponse === 'string' && runCtx.llmResponse.trim()) {
              solutionText = runCtx.llmResponse.trim();
            }
            if (typeof runCtx.ticketId === 'string' && runCtx.ticketId) {
              ticketId = runCtx.ticketId;
            } else if (sourceRun.decisions[0]?.ticketId) {
              ticketId = sourceRun.decisions[0].ticketId;
            }
            if (typeof runCtx.modelConfidence === 'number' && !ctx.modelConfidence) {
              ctx.modelConfidence = runCtx.modelConfidence;
            }
            if (sourceRun.decisions[0]) {
              ctx.metadata['sourceDecisionOutcome'] = sourceRun.decisions[0].decision;
              ctx.metadata['sourceHasOverride'] = sourceRun.decisions[0].humanOverrides.length > 0;
            }
          }
        } catch (err) {
          logger.warn({ err }, '[KB_SELF_LEARNING] Could not hydrate from sourceRunId');
        }
      }

      if (!solutionText) {
        const metaSolution = typeof ctx.metadata?.['solutionText'] === 'string'
          ? ctx.metadata['solutionText'].trim()
          : '';
        solutionText = metaSolution || ctx.ticketDescription?.trim() || '';
      }

      ctx.ticketId = ticketId;
      ctx.llmResponse = solutionText;

      if (!solutionText) {
        ctx.metadata['qualityGatePassed'] = false;
        ctx.metadata['qualityGateReason'] = 'No solution text available for ingestion';
        ctx.stepResults['extract_solution'] = {
          ticketId,
          solution: null,
          skipped: true,
          reason: 'No solution text available for ingestion',
          log: 'Skipped extraction: no solution text or completed run selected',
        };
        return ctx;
      }

      ctx.stepResults['extract_solution'] = {
        ticketId,
        sourceRunId,
        solution: solutionText,
        log: `Extracted candidate resolution (${solutionText.length} chars) for ${ticketId}`,
      };
      return ctx;
    },
  },
  {
    name: 'quality_gate',
    tool: 'quality_gate_engine',
    action: 'verify_eligibility',
    maxRetries: 3,
    dependsOn: ['extract_solution'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      if (ctx.metadata['qualityGatePassed'] === false) {
        const reason = String(ctx.metadata['qualityGateReason'] || 'No solution text available');
        ctx.stepResults['quality_gate'] = {
          passed: false,
          reason,
          log: `Quality gate rejected: ${reason}`,
        };
        return ctx;
      }

      if (ctx.metadata['sourceHasOverride'] === true) {
        ctx.metadata['qualityGatePassed'] = false;
        ctx.metadata['qualityGateReason'] = 'Human override present on source decision';
        ctx.stepResults['quality_gate'] = {
          passed: false,
          reason: 'Human override present on source decision',
          log: 'Quality gate rejected: source decision was overridden by a human operator',
        };
        return ctx;
      }

      const sourceOutcome = ctx.metadata['sourceDecisionOutcome'];
      if (typeof sourceOutcome === 'string' && sourceOutcome !== 'AUTO_RESOLVE') {
        const reason = `Source run outcome is ${sourceOutcome} (only AUTO_RESOLVE runs can auto-ingest)`;
        ctx.metadata['qualityGatePassed'] = false;
        ctx.metadata['qualityGateReason'] = reason;
        ctx.stepResults['quality_gate'] = {
          passed: false,
          reason,
          log: `Quality gate rejected: ${reason}`,
        };
        return ctx;
      }

      const ticketId = ctx.ticketId || 'JIRA-101';

      // Verify quality gate eligibility: non-overridden auto-resolution
      try {
        const ticket = await prisma.ticket.findUnique({
          where: { id: ticketId },
          include: { decisions: { include: { humanOverrides: true } } },
        });

        if (ticket) {
          const hasOverride = ticket.decisions.some((d) => d.humanOverrides.length > 0);
          if (hasOverride) {
            ctx.metadata['qualityGatePassed'] = false;
            ctx.metadata['qualityGateReason'] = 'Human override present for ticket';
            ctx.stepResults['quality_gate'] = {
              passed: false,
              reason: 'Human override present',
              log: 'Quality gate rejected: human override present for ticket',
            };
            return ctx;
          }
        }
      } catch (_) {}

      ctx.metadata['qualityGatePassed'] = true;
      ctx.stepResults['quality_gate'] = {
        passed: true,
        reason: 'Non-overridden auto-resolution eligible for ingestion',
        log: 'Quality gate passed: eligible for knowledge base ingestion',
      };
      return ctx;
    },
  },
  makeGuardrailStep({
    dependsOn: ['extract_solution'],
    getText: (ctx) => ctx.llmResponse || '',
    skipWhen: (ctx) => ({
      skip: ctx.metadata['qualityGatePassed'] === false,
      reason: ctx.metadata['qualityGateReason'],
    }),
  }),
  {
    name: 'ingest_kb',
    tool: 'chromadb',
    action: 'ingest_document',
    maxRetries: 3,
    dependsOn: ['quality_gate', 'run_guardrails'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      if (ctx.metadata['qualityGatePassed'] === false) {
        const reason = String(ctx.metadata['qualityGateReason'] || 'Quality Gate rejected');
        logger.warn(`[KB INGESTION] Skipping ingestion: ${reason}`);
        ctx.stepResults['ingest_kb'] = {
          ingested: false,
          reason,
          log: `Skipped KB ingestion (${reason})`,
        };
        return ctx;
      }

      const result = await chromaKBClient.ingestKBSolution({
        ticketId: ctx.ticketId || 'JIRA-101',
        solutionText: ctx.llmResponse,
        confidenceAtIngestion: ctx.modelConfidence || 0.90,
      });

      ctx.stepResults['ingest_kb'] = {
        ingested: result.success,
        kbId: result.kbId,
        reason: result.reason,
        log: result.success
          ? `Ingested solution into Knowledge Base (${result.kbId ?? 'OK'})`
          : `KB ingestion skipped (${result.reason ?? 'not ingested'})`,
      };
      return ctx;
    },
  },
];

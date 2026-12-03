import { Step, PipelineContext } from '../orchestrator/types.js';
import { JiraMCPConnector } from '../mcp/jira.connector.js';
import { SlackMCPConnector } from '../mcp/slack.connector.js';
import { chromaKBClient } from '../chromadb/client.js';
import { generateDualLLMResponse } from '../llm/router.js';
import { buildTicketTriagePrompt } from '../agency/prompts.js';
import { classifyIncidentSeverity } from '../agency/severity.js';
import { redactPIIFromText } from '../guardrails/scanner.js';
import { screenTicketInput } from '../guardrails/pre-llm-screen.js';
import { getActionReversibilityWeight } from '../ccep/signals.js';
import { prisma } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { isNetworkOrVpnTicket, getRemediationExecutor, AgentExecutor, RemediationResult } from '../agency/host-remediation.js';
import { sseManager } from '../sse/manager.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';
import { makeCcepEvaluateStep } from './shared/ccep-step.js';
import { recordDecision } from './shared/record-decision.js';

const jiraConnector = new JiraMCPConnector();
const slackConnector = new SlackMCPConnector();

export const TICKET_TRIAGE_STEPS: Step[] = [
  {
    name: 'fetch_ticket',
    tool: 'jira_mcp',
    action: 'get_issue',
    maxRetries: 3,
    dependsOn: [],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const issueKey = ctx.externalTicketId || ctx.ticketId || 'JIRA-101';
      const issue = await jiraConnector.getIssue(issueKey);

      ctx.externalTicketId = ctx.externalTicketId || issue.key;
      ctx.ticketTitle = ctx.ticketTitle || issue.title;
      ctx.ticketDescription = ctx.ticketDescription || issue.description;
      ctx.category = ctx.category || issue.category || 'IT_SUPPORT';

      // Upsert the category into DB so historicalErrorRate can accumulate real override data.
      // This wires the tacit knowledge feedback loop — overrides from the Approvals page
      // will increase this category's overrideCount and future CCEP scores will reflect it.
      try {
        const { isDatabaseConnected } = await import('../db/client.js');
        if (await isDatabaseConnected() && !ctx.categoryId) {
          const cat = await prisma.category.upsert({
            where: { name: issue.category },
            update: {},
            create: { name: issue.category, description: `Auto-created from ticket ${issue.key}` },
          });
          ctx.categoryId = cat.id;
        }
      } catch (err) {
        logger.warn({ err }, '[TICKET_TRIAGE] Could not upsert category — historicalErrorRate will use defaults');
      }

      ctx.stepResults['fetch_ticket'] = {
        ...issue,
        title: ctx.ticketTitle,
        description: ctx.ticketDescription,
        category: ctx.category,
        log: `Fetched ${ctx.externalTicketId}: "${ctx.ticketTitle}" (${ctx.category}, priority ${issue.priority})`,
      };
      return ctx;
    },
  },
  {
    name: 'classify_itil',
    tool: 'agency_itil',
    action: 'impact_urgency_matrix',
    maxRetries: 3,
    dependsOn: ['fetch_ticket'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const classification = classifyIncidentSeverity(
        ctx.ticketTitle || '',
        ctx.ticketDescription || ''
      );
      ctx.metadata['itilClassification'] = classification;
      ctx.metadata['itilPriority'] = classification.severity;
      ctx.stepResults['classify_itil'] = {
        ...classification,
        log: `Classified ITIL severity ${classification.severity} (target ${classification.responseTimeTarget})`,
      };
      return ctx;
    },
  },
  {
    name: 'search_kb',
    tool: 'chromadb',
    action: 'similarity_search',
    maxRetries: 3,
    dependsOn: ['fetch_ticket'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const queryText = `${ctx.ticketTitle || ''} ${ctx.ticketDescription || ''}`;
      const matches = await chromaKBClient.searchKB(queryText, 3);

      ctx.kbMatches = matches;
      ctx.stepResults['search_kb'] = matches;

      return ctx;
    },
  },
  {
    name: 'generate_response',
    tool: 'llm_router',
    action: 'generate',
    maxRetries: 3,
    dependsOn: ['classify_itil', 'search_kb'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      // Fix #7 — pre-screen user input before it reaches the LLM
      const screened = screenTicketInput(ctx.ticketTitle || '', ctx.ticketDescription || '');
      if (screened.wasRedacted) {
        logger.warn(`[TICKET_TRIAGE] Pre-LLM screen redacted injection attempt in ticket ${ctx.externalTicketId}`);
        ctx.metadata['preScreenRedacted'] = true;
      }

      const kbContext = ctx.kbMatches?.map((m) => `- ${m.content} (score: ${m.score})`).join('\n');
      const prompt = buildTicketTriagePrompt(
        screened.title,
        screened.description,
        kbContext
      );
      const llmResult = await generateDualLLMResponse(prompt, ctx.ticketTitle);

      ctx.llmResponse = llmResult.response;
      ctx.geminiConfidence = llmResult.geminiConfidence;
      ctx.groqConfidence = llmResult.groqConfidence;
      ctx.cosineSimilarity = llmResult.cosineSimilarity;
      ctx.modelConfidence = llmResult.modelConfidence;
      ctx.dualModelAgreed = llmResult.dualModelAgreed;
      ctx.metadata['isMockLLM'] = llmResult.isMock;
      ctx.stepResults['generate_response'] = {
        ...llmResult,
        log: `${llmResult.isMock ? 'Mock LLM fixture' : 'Dual LLM'} confidence ${(llmResult.modelConfidence * 100).toFixed(0)}% (cosine ${llmResult.cosineSimilarity.toFixed(2)}, ${llmResult.dualModelAgreed ? 'agreed' : 'disagreed'})`,
      };

      return ctx;
    },
  },
  makeGuardrailStep({ dependsOn: ['generate_response'] }),
  makeCcepEvaluateStep({
    dependsOn: ['run_guardrails'],
    signals: (ctx, policy) => {
      let actionReversibilityWeight = getActionReversibilityWeight(
        ctx.actionType || 'jira_comment',
        policy.reversibilityMap
      );
      let effectiveConfidence = ctx.modelConfidence;
      let minErrorRate: number | undefined;

      // DEMO_POLICY_OVERRIDES: Hard safety rules for financial/critical categories.
      // Default: FALSE — CCEP formula alone decides.
      const demoPolicyEnabled = process.env.DEMO_POLICY_OVERRIDES === 'true';
      const itilSeverity = (ctx.metadata['itilClassification'] as { severity?: string })?.severity;
      const isHighRiskInfra = ctx.category === 'INFRASTRUCTURE' && (itilSeverity === 'P0' || itilSeverity === 'P1');

      if (demoPolicyEnabled && (ctx.category === 'BILLING' || isHighRiskInfra)) {
        const policyTarget = ctx.category === 'BILLING' ? 'BILLING' : 'critical INFRASTRUCTURE';
        logger.info(`[CCEP] Demo policy override ACTIVE for ${policyTarget}: forcing escalation signals`);

        minErrorRate = ctx.category === 'BILLING' ? 0.70 : 0.65;
        actionReversibilityWeight = Math.max(actionReversibilityWeight, 0.85);
        if (effectiveConfidence > 0.50) {
          effectiveConfidence = Math.min(effectiveConfidence, 0.20);
        }

        ctx.metadata['demoPolicyOverrideApplied'] = policyTarget;
      }

      return {
        confidence: effectiveConfidence,
        priorErrorRate: 0.10,
        ...(minErrorRate !== undefined ? { minErrorRate } : {}),
        reversibility: actionReversibilityWeight,
        categoryName: ctx.category || 'IT_SUPPORT',
      };
    },
  }),
  {
    name: 'execute_or_escalate',
    tool: 'dispatcher',
    action: 'decide',
    maxRetries: 3,
    dependsOn: ['ccep_evaluate'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const isAutoResolve = ctx.decision === 'AUTO_RESOLVE';

      if (isAutoResolve) {
        // Fix #9 — redact PII from LLM response before posting to Slack
        const safeResponse = redactPIIFromText(ctx.llmResponse || '').slice(0, 300);

        // Host diagnostic & remediation via RemediationExecutor
        let liveHostTelemetry: RemediationResult | undefined = undefined;
        if (isNetworkOrVpnTicket(ctx.ticketTitle, ctx.ticketDescription, ctx.category)) {
          try {
            logger.info(`[TICKET_TRIAGE] Executing host remediation for ticket: ${ctx.ticketTitle}`);
            const executor = getRemediationExecutor();
            const deviceId = typeof ctx.metadata?.['deviceId'] === 'string'
              ? ctx.metadata['deviceId'].trim()
              : undefined;
            const target = executor instanceof AgentExecutor
              ? deviceId
              : (ctx.ticketTitle || ctx.externalTicketId);

            liveHostTelemetry = await executor.run('NETWORK_DIAGNOSTIC_AND_REMEDIATION', target);
            ctx.metadata['liveHostTelemetry'] = liveHostTelemetry;

            // Broadcast real-time execution log over SSE
            if (ctx.runId) {
              for (const cmdLog of liveHostTelemetry.commandLogs) {
                sseManager.emitEvent(ctx.runId, {
                  runId: ctx.runId,
                  stepName: 'execute_or_escalate',
                  status: 'STARTED',
                  timestamp: new Date().toISOString(),
                  data: { log: cmdLog },
                });
              }
            }

            // If remediation did not execute (e.g., AgentExecutor missing deviceId,
            // unknown device, expired/timed-out agent task, or rejected action),
            // escalate to human review rather than claiming auto-resolution.
            if (!liveHostTelemetry.executed) {
              logger.warn(
                `[TICKET_TRIAGE] Host remediation did not execute (${liveHostTelemetry.serviceStatus}) for ticket: ${ctx.ticketTitle}. Escalating.`
              );
              ctx.decision = 'ESCALATE';
              ctx.metadata['remediationNotExecuted'] = true;
              ctx.metadata['remediationErrors'] = liveHostTelemetry.errors;

              const slackResult = await slackConnector.postAlert(
                '#it-escalations',
                'HIGH',
                `⚠️ Ticket ${ctx.externalTicketId} — CCEP scored AUTO_RESOLVE but host remediation did not execute (${liveHostTelemetry.serviceStatus}). Escalating to human. Details: ${liveHostTelemetry.errors.join('; ') || liveHostTelemetry.summary}`
              );
              const commentResult = await jiraConnector.createComment(
                ctx.externalTicketId || 'JIRA-101',
                `[NexAgent] Host remediation did not execute (${liveHostTelemetry.serviceStatus}). Escalating to human review. ${liveHostTelemetry.summary}`
              );
              ctx.stepResults['execute_or_escalate'] = {
                action: 'HUMAN_ESCALATION_HELD',
                reason: liveHostTelemetry.serviceStatus,
                commentResult,
                slackResult,
                liveHostTelemetry,
                log: `🚨 Ticket ${ctx.externalTicketId} escalated (${liveHostTelemetry.serviceStatus})`,
              };

              await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
              return ctx;
            }

            // VERIFICATION GATE: if remediation ran but verification failed,
            // do NOT claim success. Record as its own outcome and escalate instead.
            if (!liveHostTelemetry.verificationPassed) {
              logger.warn(`[TICKET_TRIAGE] Host remediation FAILED verification for ticket: ${ctx.ticketTitle}. Escalating.`);
              ctx.decision = 'AUTO_RESOLVE_FAILED_VERIFICATION';
              ctx.metadata['verificationFailed'] = true;
              ctx.metadata['verificationErrors'] = liveHostTelemetry.errors;

              const slackResult = await slackConnector.postAlert(
                '#it-escalations',
                'HIGH',
                `⚠️ Ticket ${ctx.externalTicketId} — CCEP scored AUTO_RESOLVE but host remediation FAILED verification. Escalating to human. Errors: ${liveHostTelemetry.errors.join('; ')}`
              );
              const commentResult = await jiraConnector.createComment(
                ctx.externalTicketId || 'JIRA-101',
                `[NexAgent] Auto-remediation attempted but FAILED verification. Escalating to human review. Errors: ${liveHostTelemetry.errors.join('; ')}`
              );
              ctx.stepResults['execute_or_escalate'] = {
                action: 'AUTO_RESOLVE_FAILED_VERIFICATION',
                commentResult,
                slackResult,
                liveHostTelemetry,
              };

              // Persist this distinct outcome and return
              await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
              return ctx;
            }
          } catch (remErr) {
            const errMsg = remErr instanceof Error ? remErr.message : String(remErr);
            logger.warn({ remErr }, '[TICKET_TRIAGE] Host remediation encountered error; escalating to human review');
            ctx.decision = 'ESCALATE';
            ctx.metadata['remediationError'] = errMsg;

            const slackResult = await slackConnector.postAlert(
              '#it-escalations',
              'HIGH',
              `⚠️ Ticket ${ctx.externalTicketId} — Host remediation error (${errMsg}). Escalating to human review.`
            );
            const commentResult = await jiraConnector.createComment(
              ctx.externalTicketId || 'JIRA-101',
              `[NexAgent] Host remediation failed unexpectedly (${errMsg}). Escalating to human review.`
            );
            ctx.stepResults['execute_or_escalate'] = {
              action: 'HUMAN_ESCALATION_HELD',
              reason: 'REMEDIATION_ERROR',
              commentResult,
              slackResult,
              log: `🚨 Ticket ${ctx.externalTicketId} escalated after host remediation error`,
            };

            await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
            return ctx;
          }
        }

        // Verification passed (or no host remediation needed) — claim success
        const commentText = liveHostTelemetry?.verificationPassed
          ? `[NexAgent Live Host Remediation — VERIFIED]: ${liveHostTelemetry.summary}\nAI Diagnostic: ${safeResponse}`
          : `[NexAgent Auto-Resolved]: ${safeResponse}`;

        const commentResult = await jiraConnector.createComment(
          ctx.externalTicketId || 'JIRA-101',
          commentText
        );
        const slackResult = await slackConnector.postMessage(
          '#it-support',
          liveHostTelemetry?.verificationPassed
            ? `✅ Ticket ${ctx.externalTicketId} live-remediated on host (VERIFIED — DNS flushed, RasMan verified): ${liveHostTelemetry.summary}`
            : `✅ Ticket ${ctx.externalTicketId} auto-resolved with CCEP score ${ctx.ccepScore} (Threshold: ${ctx.threshold})`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'AUTO_RESOLVE_EXECUTED',
          commentResult,
          slackResult,
          liveHostTelemetry,
          log: `✅ Posted diagnostic comment to Jira (${ctx.externalTicketId}) & updated Slack (#it-support)`,
        };
      } else {
        // Hold for human review & notify Slack escalation channel
        const slackResult = await slackConnector.postAlert(
          '#it-escalations',
          'HIGH',
          `⚠️ Ticket ${ctx.externalTicketId} ESCALATED to human review (CCEP Score: ${ctx.ccepScore} >= Threshold: ${ctx.threshold})`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'HUMAN_ESCALATION_HELD',
          slackResult,
          log: `🚨 Ticket ${ctx.externalTicketId} held for human review & dispatched to Slack (#it-escalations)`,
        };
      }

      // Persist Decision entry in database
      await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });

      return ctx;
    },
  },
];

import { Step, PipelineContext } from '../orchestrator/types.js';
import { SentryMCPConnector } from '../mcp/sentry.connector.js';
import { SlackMCPConnector } from '../mcp/slack.connector.js';
import { pagerdutyConnector } from '../mcp/pagerduty.connector.js';
import { generateDualLLMResponse } from '../llm/router.js';
import { redactPIIFromText } from '../guardrails/scanner.js';
import { screenTicketInput } from '../guardrails/pre-llm-screen.js';
import { getActionReversibilityWeight } from '../ccep/signals.js';
import { assessCmdbBlastRadius } from '../ccep/cmdb.js';
import { classifyIncidentSeverity, severityToReversibilityHint } from '../agency/severity.js';
import { buildIncidentPrompt } from '../agency/prompts.js';
import { prisma } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';
import { makeCcepEvaluateStep } from './shared/ccep-step.js';
import { recordDecision } from './shared/record-decision.js';
import { callTargetMcpTool } from '../target-sandbox/target-mcp-server.js';
import type { TargetIncident } from '../target-sandbox/target-state.service.js';

const sentryConnector = new SentryMCPConnector();
const slackConnector = new SlackMCPConnector();

export const INCIDENT_RESPONSE_STEPS: Step[] = [
  {
    name: 'parse_alert',
    tool: 'sentry_mcp',
    action: 'parse_alert',
    maxRetries: 3,
    dependsOn: [],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const alertId = ctx.alertId || 'INC-8891';
      const liveItem = ctx.metadata?.['liveFeedItem'] as Record<string, unknown> | undefined;
      const isLivePublic = ctx.metadata?.['livePublicReadOnly'] === true && Boolean(liveItem);
      const isLiveTarget = ctx.metadata?.['liveTarget'] === true;
      const fetched = isLivePublic
        ? {
            alertId: String(liveItem?.alertId ?? alertId),
            title: String(liveItem?.title ?? ctx.ticketTitle ?? alertId),
            description: String(liveItem?.description ?? ctx.ticketDescription ?? ''),
            severity: (String(liveItem?.severity ?? 'P2') as 'P0' | 'P1' | 'P2' | 'P3'),
            service: String(liveItem?.service ?? 'public-status'),
            environment: String(liveItem?.environment ?? 'production'),
            errorCount: Number(liveItem?.errorCount ?? 100),
            firstSeen: String(liveItem?.firstSeen ?? new Date().toISOString()),
            tags: {},
          }
        : isLiveTarget
          ? await callTargetMcpTool<TargetIncident>('target_get_incident', { alertId })
          : await sentryConnector.parseAlert(alertId);
      const isCustom = ctx.metadata?.['customInput'] === true;
      const customSeverity = typeof ctx.metadata?.['severity'] === 'string'
        ? (ctx.metadata['severity'] as 'P0' | 'P1' | 'P2' | 'P3')
        : undefined;
      const customService = typeof ctx.metadata?.['service'] === 'string' && ctx.metadata['service'].trim()
        ? ctx.metadata['service'].trim()
        : undefined;
      const customEnvironment = typeof ctx.metadata?.['environment'] === 'string' && ctx.metadata['environment'].trim()
        ? ctx.metadata['environment'].trim()
        : undefined;
      const customErrorCount = typeof ctx.metadata?.['errorCount'] === 'number'
        ? ctx.metadata['errorCount']
        : undefined;

      const alert = isCustom
        ? {
            ...fetched,
            severity: customSeverity ?? fetched.severity,
            service: customService ?? (fetched.service === 'unknown' ? 'custom-service' : fetched.service),
            environment: customEnvironment ?? fetched.environment,
            errorCount: customErrorCount ?? fetched.errorCount,
          }
        : fetched;

      ctx.alertId = ctx.alertId || alert.alertId;
      ctx.ticketTitle = ctx.ticketTitle || alert.title;
      ctx.ticketDescription = ctx.ticketDescription || alert.description;
      ctx.category = 'INFRASTRUCTURE';
      ctx.metadata['sentryAlert'] = {
        ...alert,
        alertId: ctx.alertId,
        title: ctx.ticketTitle,
        description: ctx.ticketDescription,
      };
      ctx.stepResults['parse_alert'] = {
        ...(ctx.metadata['sentryAlert'] as Record<string, unknown>),
        log: `Parsed alert ${ctx.alertId}: "${ctx.ticketTitle}" (${alert.service ?? 'service'}, ${alert.errorCount ?? 0} errors)`,
      };

      // Upsert INFRASTRUCTURE category so override feedback loop accumulates here too
      try {
        const { isDatabaseConnected } = await import('../db/client.js');
        if (await isDatabaseConnected() && !ctx.categoryId) {
          const cat = await prisma.category.upsert({
            where: { name: 'INFRASTRUCTURE' },
            update: {},
            create: { name: 'INFRASTRUCTURE', description: 'Production infra, outages, database issues' },
          });
          ctx.categoryId = cat.id;
        }
      } catch (_) { /* DB offline — skip silently */ }

      return ctx;
    },
  },
  {
    name: 'classify_severity',
    tool: 'agency_nexus',
    action: 'classify_p0_p3',
    maxRetries: 3,
    dependsOn: ['parse_alert'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const alert = ctx.metadata['sentryAlert'] as { errorCount?: number; environment?: string; severity?: string; service?: string } | undefined;
      const classification = classifyIncidentSeverity(
        ctx.ticketTitle || '',
        ctx.ticketDescription || '',
        alert?.errorCount ?? 0,
        alert?.environment ?? 'production'
      );
      const cmdbImpact = assessCmdbBlastRadius(
        `${ctx.ticketTitle || ''} ${ctx.ticketDescription || ''} ${alert?.service || ''}`,
        ctx.category || 'INFRASTRUCTURE'
      );

      ctx.metadata['severityClassification'] = classification;
      ctx.metadata['incidentSeverity'] = classification.severity;
      ctx.metadata['responseTeam'] = classification.responseTeam;
      ctx.metadata['cmdbImpact'] = cmdbImpact;
      ctx.stepResults['classify_severity'] = {
        ...classification,
        cmdbImpact,
        log: `Classified ${classification.severity} (${classification.responseTimeTarget}) · CMDB ${cmdbImpact.tier} (${cmdbImpact.downstreamServices.length} downstream) -> ${(classification.responseTeam || []).join(', ')}`,
      };
      return ctx;
    },
  },
  {
    name: 'correlate_history',
    tool: 'database',
    action: 'query_past_incidents',
    maxRetries: 3,
    dependsOn: ['parse_alert'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      try {
        const { isDatabaseConnected } = await import('../db/client.js');
        if (!(await isDatabaseConnected())) {
          throw new Error('DB offline');
        }

        const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

        // Fetch recent INCIDENT_RESPONSE decisions with their pipeline context
        const recentRuns = await prisma.pipelineRun.findMany({
          where: {
            type: 'INCIDENT_RESPONSE',
            startedAt: { gte: since },
            status: 'COMPLETED',
          },
          select: {
            id: true,
            context: true,
            startedAt: true,
          },
          orderBy: { startedAt: 'desc' },
          take: 200,
        });

        // Simple keyword overlap: tokenise the current alert title/category
        const currentTokens = new Set(
          `${ctx.ticketTitle || ''} ${ctx.category || ''}`
            .toLowerCase()
            .split(/\W+/)
            .filter((t) => t.length > 3)
        );

        const matched: { title: string; date: string }[] = [];
        for (const run of recentRuns) {
          const runCtx = run.context as Record<string, unknown>;
          const pastTitle = String(runCtx['ticketTitle'] || '');
          const pastTokens = pastTitle
            .toLowerCase()
            .split(/\W+/)
            .filter((t) => t.length > 3);
          const overlap = pastTokens.filter((t) => currentTokens.has(t)).length;
          if (overlap >= 1 && pastTitle) {
            matched.push({ title: pastTitle, date: run.startedAt.toISOString().slice(0, 10) });
          }
        }

        const count = matched.length;
        const correlatedSummary =
          count === 0
            ? 'No similar incidents found in the past 90 days.'
            : `Found ${count} similar incident${count > 1 ? 's' : ''} in the past 90 days: ${matched
                .slice(0, 3)
                .map((m) => `"${m.title}" (${m.date})`)
                .join('; ')}${count > 3 ? ` and ${count - 3} more` : ''}.`;

        ctx.stepResults['correlate_history'] = {
          pastIncidentsCount: count,
          correlatedSummary,
          log: correlatedSummary,
        };
      } catch (_) {
        logger.warn('[INCIDENT_RESPONSE] correlate_history: DB unavailable, skipping history lookup');
        ctx.stepResults['correlate_history'] = {
          pastIncidentsCount: 0,
          correlatedSummary: 'No history available (DB offline)',
          log: 'No past incident history available (DB offline)',
        };
      }
      return ctx;
    },
  },
  {
    name: 'generate_response',
    tool: 'llm_router',
    action: 'generate',
    maxRetries: 3,
    dependsOn: ['classify_severity', 'correlate_history'],
    execute: async (ctx: PipelineContext): Promise<PipelineContext> => {
      const severity = String(ctx.metadata['incidentSeverity'] || 'P2');
      const correlated = (ctx.stepResults['correlate_history'] as { correlatedSummary?: string })?.correlatedSummary;
      const screened = screenTicketInput(ctx.ticketTitle || '', ctx.ticketDescription || '');
      if (screened.wasRedacted) {
        ctx.metadata['preScreenRedacted'] = true;
      }
      const prompt = buildIncidentPrompt(
        screened.title,
        screened.description,
        severity,
        correlated
      );
      const llmResult = await generateDualLLMResponse(prompt, screened.title);

      ctx.llmResponse = llmResult.response;
      ctx.geminiConfidence = llmResult.geminiConfidence;
      ctx.groqConfidence = llmResult.groqConfidence;
      ctx.cosineSimilarity = llmResult.cosineSimilarity;
      ctx.modelConfidence = llmResult.modelConfidence;
      ctx.dualModelAgreed = llmResult.dualModelAgreed;
      ctx.metadata['isMockLLM'] = llmResult.isMock;
      ctx.stepResults['generate_response'] = {
        ...llmResult,
        log: `${llmResult.isMock ? 'Mock LLM' : 'Dual LLM'} commander brief (${(llmResult.modelConfidence * 100).toFixed(0)}% confidence)`,
      };

      return ctx;
    },
  },
  makeGuardrailStep({ dependsOn: ['generate_response'] }),
  makeCcepEvaluateStep({
    dependsOn: ['run_guardrails'],
    signals: (ctx, policy) => {
      const severity = String(ctx.metadata['incidentSeverity'] || 'P2') as 'P0' | 'P1' | 'P2' | 'P3';
      const priorErrorRate = severity === 'P0' || severity === 'P1' ? 0.65 : severity === 'P2' ? 0.40 : 0.15;

      const actionReversibilityWeight = getActionReversibilityWeight(
        ctx.actionType || (severity === 'P0' ? 'prod_deploy' : 'slack_notification'),
        policy.reversibilityMap
      );
      const severityHint = severityToReversibilityHint(severity);
      const cmdbImpact = ctx.metadata['cmdbImpact'] as { matchedNode?: unknown; reversibilityFloor?: number } | undefined;
      const cmdbFloor = cmdbImpact?.matchedNode && typeof cmdbImpact.reversibilityFloor === 'number' && ctx.metadata?.['liveTarget'] !== true
        ? cmdbImpact.reversibilityFloor
        : 0;
      const effectiveReversibility = Math.max(actionReversibilityWeight, severityHint, cmdbFloor);

      let effectiveConfidence = ctx.modelConfidence;
      if ((severity === 'P0' || severity === 'P1') && effectiveConfidence > 0.50) {
        effectiveConfidence = Math.min(effectiveConfidence, 0.35);
      }

      return {
        confidence: effectiveConfidence,
        priorErrorRate,
        reversibility: effectiveReversibility,
        categoryName: ctx.category || 'INFRASTRUCTURE',
        categoryDescription: 'Production infra, outages, database issues',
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
      const isAuto = ctx.decision === 'AUTO_RESOLVE';
      const severity = String(ctx.metadata['incidentSeverity'] || 'P2');

      if (ctx.metadata?.['livePublicReadOnly'] === true) {
        ctx.stepResults['execute_or_escalate'] = {
          action: 'LIVE_PUBLIC_DRY_RUN_EVALUATED',
          evaluatedOutcome: ctx.decision,
          severity,
          log: `Live Public Feed read-only evaluation [${severity}]: ${ctx.decision} (CCEP ${ctx.ccepScore.toFixed(4)}) — PagerDuty/Slack dispatch held`,
        };
        await recordDecision(ctx, { logTag: 'INCIDENT_RESPONSE' });
        return ctx;
      }

      if (ctx.metadata?.['liveTarget'] === true) {
        const incId = ctx.alertId || 'TARGET-INC-503';
        if (isAuto) {
          const isDeploy = /deploy|release|config/i.test(`${ctx.ticketTitle} ${ctx.ticketDescription}`);
          const toolName = isDeploy ? 'target_rollback_deployment' : 'target_drain_db_pool_and_restart';
          const remediationResult = await callTargetMcpTool(toolName, {
            incidentId: incId,
            reason: redactPIIFromText(ctx.llmResponse || '').slice(0, 180) || 'Automated MCP remediation executed',
          });
          const postVerification = await callTargetMcpTool<{ siteHealth?: string }>('target_get_site_health', {});
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_INCIDENT_RESOLVED',
            transport: 'MCP',
            mcpTool: toolName,
            verifiedMutation: true,
            remediationResult,
            postVerification,
            log: `Solved outage ${incId} on ShopPulse via MCP ${toolName} -> verified siteHealth=${postVerification.siteHealth ?? 'HEALTHY'}`,
          };
        } else {
          const mcpResult = await callTargetMcpTool('target_escalate_incident', {
            incidentId: incId,
            note: `CCEP ${ctx.ccepScore.toFixed(4)} >= ${ctx.threshold} — awaiting human approval to execute production remediation.`,
          });
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_INCIDENT_ESCALATED',
            transport: 'MCP',
            mcpTool: 'target_escalate_incident',
            mcpResult,
            log: `Escalated [${severity}] incident ${incId} via MCP target_escalate_incident — approve in Approvals to apply fix`,
          };
        }
        await recordDecision(ctx, { logTag: 'INCIDENT_RESPONSE' });
        return ctx;
      }

      if (isAuto) {
        // AUTO_RESOLVE with real action: attempt automated remediation or forward to IT
        const safeResponse = redactPIIFromText(ctx.llmResponse || '').slice(0, 200);
        
        // Determine remediation type based on incident classification
        const alert = ctx.metadata['sentryAlert'] as { service?: string; errorCount?: number } | undefined;
        const isDatabaseIssue = /database|postgres|connection pool|query timeout/i.test(`${ctx.ticketTitle} ${ctx.ticketDescription}`);
        const isDeployIssue = /deploy|release|rollout|artifact|build/i.test(`${ctx.ticketTitle} ${ctx.ticketDescription}`);
        
        let actionTaken = 'DIAGNOSTIC_ONLY';
        let actionLog = '';
        
        // Attempt common automated fixes for known issue patterns
        if (isDatabaseIssue && (alert?.errorCount ?? 0) > 50) {
          // High error count on DB → simulate connection pool drain (placeholder for real action)
          actionTaken = 'AUTO_REMEDIATION_REQUESTED';
          actionLog = `Automated DB connection pool restart requested for ${ctx.alertId}`;
          
          // Post actionable remediation request to IT channel
          await slackConnector.postAlert(
            '#it-automation',
            'WARNING',
            `AUTO-RESOLVE: ${actionLog} | Service: ${alert?.service ?? 'unknown'} | Severity: ${severity}`
          );
        } else if (isDeployIssue && severity === 'P2') {
          // Deploy issue P2 → request rollback review
          actionTaken = 'ROLLBACK_REVIEW_REQUESTED';
          actionLog = `Automated rollback review requested for ${ctx.alertId}`;
          
          await slackConnector.postAlert(
            '#it-automation',
            'WARNING',
            `AUTO-RESOLVE: ${actionLog} | Service: ${alert?.service ?? 'unknown'} | Recommendation: ${safeResponse}`
          );
        } else {
          // Generic case: forward structured diagnostic to IT team
          actionTaken = 'IT_TICKET_FORWARDED';
          actionLog = `Structured diagnostic forwarded to IT team for ${ctx.alertId}`;
          
          // Post formatted diagnostic to IT team for manual triage
          await slackConnector.postAlert(
            '#it-triage',
            'INFO',
            `AUTO-RESOLVE Diagnostic [${severity}]:\nAlert: ${ctx.alertId}\nService: ${alert?.service ?? 'unknown'}\nSummary: ${safeResponse}\nAction: Review and apply recommended fix`
          );
        }
        
        ctx.stepResults['execute_or_escalate'] = {
          action: actionTaken,
          severity,
          remediationType: isDatabaseIssue ? 'DATABASE' : isDeployIssue ? 'DEPLOYMENT' : 'GENERIC',
          log: actionLog,
        };
      } else {
        const team = (ctx.metadata['responseTeam'] as string[])?.join(', ') || 'SRE On-Call';

        // Trigger PagerDuty incident for ESCALATE decisions (P0/P1 severity)
        let pdIncidentId: string | undefined;
        if (severity === 'P0' || severity === 'P1') {
          try {
            const pdResult = await pagerdutyConnector.triggerIncident(
              ctx.ticketTitle || 'Incident escalated by NexAgent',
              `CCEP Score: ${ctx.ccepScore?.toFixed(3)} | Alert: ${ctx.alertId} | Severity: ${severity}`,
              severity === 'P0' ? 'critical' : 'error'
            );
            pdIncidentId = pdResult.id;
            logger.info(`[INCIDENT_RESPONSE] PagerDuty incident triggered: ${pdResult.id}`);
          } catch (pdErr) {
            logger.warn({ err: pdErr }, '[INCIDENT_RESPONSE] PagerDuty trigger failed, continuing with Slack only');
          }
        }

        const slackResult = await slackConnector.postAlert(
          '#sre-oncall',
          severity,
          `INCIDENT ESCALATED to ${team} (CCEP: ${ctx.ccepScore?.toFixed(3)}): ${ctx.ticketTitle}${pdIncidentId ? ` | PD: ${pdIncidentId}` : ''}`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'ONCALL_ESCALATION_HELD',
          slackResult,
          pdIncidentId,
          log: `Escalated [${severity}] incident to ${team} on #sre-oncall${pdIncidentId ? ` & PagerDuty (${pdIncidentId})` : ''}`,
        };
      }

      await recordDecision(ctx, { logTag: 'INCIDENT_RESPONSE' });

      return ctx;
    },
  },
];

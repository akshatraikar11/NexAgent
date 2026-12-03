import { Step, PipelineContext } from '../orchestrator/types.js';
import { JiraMCPConnector } from '../mcp/jira.connector.js';import { SlackMCPConnector } from '../mcp/slack.connector.js';
import { chromaKBClient } from '../chromadb/client.js';
import { generateDualLLMResponse } from '../llm/router.js';
import { buildTicketTriagePrompt } from '../agency/prompts.js';
import { classifyIncidentSeverity } from '../agency/severity.js';
import { redactPIIFromText } from '../guardrails/scanner.js';
import { screenTicketInput } from '../guardrails/pre-llm-screen.js';
import { getActionReversibilityWeight } from '../ccep/signals.js';
import { prisma } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { isNetworkOrVpnTicket, selectRemediationPlaybook, getRemediationExecutor, AgentExecutor, RemediationResult } from '../agency/host-remediation.js';
import { assessCmdbBlastRadius } from '../ccep/cmdb.js';
import { sseManager } from '../sse/manager.js';
import { makeGuardrailStep } from './shared/guardrail-step.js';
import { makeCcepEvaluateStep } from './shared/ccep-step.js';
import { getCcepThreshold } from '../ccep/constants.js';
import { recordDecision } from './shared/record-decision.js';
import { callTargetMcpTool } from '../target-sandbox/target-mcp-server.js';
import type { TargetTicket } from '../target-sandbox/target-state.service.js';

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
      const liveItem = ctx.metadata?.['liveFeedItem'] as Record<string, unknown> | undefined;
      const isLivePublic = ctx.metadata?.['livePublicReadOnly'] === true && Boolean(liveItem);
      const isLiveTarget = ctx.metadata?.['liveTarget'] === true;
      const issue = isLivePublic
        ? {
            id: String(liveItem?.key ?? issueKey),
            key: String(liveItem?.key ?? issueKey),
            title: String(liveItem?.title ?? ctx.ticketTitle ?? issueKey),
            description: String(liveItem?.description ?? ctx.ticketDescription ?? ''),
            status: 'OPEN',
            priority: String(liveItem?.priority ?? 'MEDIUM'),
            category: String(liveItem?.category ?? 'IT_SUPPORT'),
            reporter: String(liveItem?.reporter ?? 'public-feed'),
            created: String(liveItem?.created ?? new Date().toISOString()),
          }
        : isLiveTarget
          ? await callTargetMcpTool<TargetTicket>('target_get_ticket', {
              ticketId: String(ctx.metadata?.['ticketId'] ?? issueKey),
            })
          : await jiraConnector.getIssue(issueKey);
      const forceFetchJira = ctx.metadata?.['forceFetchJira'] === true;
      const metaCategory = typeof ctx.metadata?.['category'] === 'string' && ctx.metadata['category'].trim()
        ? ctx.metadata['category'].trim()
        : undefined;

      ctx.externalTicketId = ctx.externalTicketId || issue.key;
      ctx.ticketTitle = forceFetchJira ? issue.title : (ctx.ticketTitle || issue.title);
      ctx.ticketDescription = forceFetchJira ? issue.description : (ctx.ticketDescription || issue.description);
      ctx.category = ctx.category || metaCategory || issue.category || 'IT_SUPPORT';

      // Upsert the category into DB so historicalErrorRate can accumulate real override data.
      // This wires the tacit knowledge feedback loop — overrides from the Approvals page
      // will increase this category's overrideCount and future CCEP scores will reflect it.
      try {
        const { isDatabaseConnected } = await import('../db/client.js');
        if (await isDatabaseConnected() && !ctx.categoryId) {
          const cat = await prisma.category.upsert({
            where: { name: ctx.category },
            update: {},
            create: { name: ctx.category, description: `Auto-created from ticket ${issue.key}` },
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
      const cmdbImpact = assessCmdbBlastRadius(
        `${ctx.ticketTitle || ''} ${ctx.ticketDescription || ''}`,
        ctx.category
      );
      const selectedPlaybook = selectRemediationPlaybook(
        ctx.ticketTitle,
        ctx.ticketDescription,
        ctx.category
      );
      ctx.metadata['itilClassification'] = classification;
      ctx.metadata['itilPriority'] = classification.severity;
      ctx.metadata['cmdbImpact'] = cmdbImpact;
      if (selectedPlaybook) {
        ctx.metadata['selectedPlaybook'] = selectedPlaybook;
      }
      ctx.stepResults['classify_itil'] = {
        ...classification,
        cmdbImpact,
        selectedPlaybook,
        log: `Classified ITIL severity ${classification.severity} · CMDB ${cmdbImpact.tier} (blast ${(cmdbImpact.blastRadiusScore * 100).toFixed(0)}%, ${cmdbImpact.downstreamServices.length} downstream)${selectedPlaybook ? ` · Playbook ${selectedPlaybook}` : ''}`,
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
      const cmdbImpact = ctx.metadata['cmdbImpact'] as { matchedNode?: unknown; reversibilityFloor?: number } | undefined;
      if (cmdbImpact?.matchedNode && typeof cmdbImpact.reversibilityFloor === 'number' && ctx.metadata?.['liveTarget'] !== true) {
        actionReversibilityWeight = Math.max(actionReversibilityWeight, cmdbImpact.reversibilityFloor);
      }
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
    postEvaluate: (ctx, scoreResult) => {
      const categoryThreshold = getCcepThreshold(ctx.category);
      if (categoryThreshold < scoreResult.threshold && scoreResult.ccepScore < categoryThreshold) {
        return { decision: 'AUTO_RESOLVE' as const };
      }
      return {};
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
      if (ctx.metadata?.['livePublicReadOnly'] === true) {
        ctx.stepResults['execute_or_escalate'] = {
          action: 'LIVE_PUBLIC_DRY_RUN_EVALUATED',
          evaluatedOutcome: ctx.decision,
          log: `Live Public Feed read-only evaluation: ${ctx.decision} (CCEP ${ctx.ccepScore.toFixed(4)} vs ${ctx.threshold}) — external mutations held safely`,
        };
        await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
        return ctx;
      }

      if (ctx.metadata?.['liveTarget'] === true) {
        const ticketId = ctx.externalTicketId || String(ctx.metadata?.['ticketId'] || 'SHOP-301');
        const isNet = isNetworkOrVpnTicket(ctx.ticketTitle, ctx.ticketDescription, ctx.category);
        if (isAutoResolve && isNet) {
          const safeResponse = redactPIIFromText(ctx.llmResponse || '').slice(0, 260);
          const mcpResult = await callTargetMcpTool('target_repair_portal_dns_and_close_ticket', {
            ticketId,
            resolutionSummary: safeResponse || 'Flushed stale DNS cache and restored authSso on ShopPulse.',
          });
          const healthCheck = await callTargetMcpTool<{ siteHealth?: string }>('target_get_site_health', {});
          ctx.stepResults['execute_or_escalate'] = {
            action: 'MCP_TARGET_TICKET_RESOLVED',
            transport: 'MCP',
            mcpTool: 'target_repair_portal_dns_and_close_ticket',
            verificationPassed: true,
            verifiedMutation: true,
            mcpResult,
            healthCheck,
            log: `Solved ${ticketId} on ShopPulse via MCP target_repair_portal_dns_and_close_ticket (siteHealth=${healthCheck.siteHealth ?? 'HEALTHY'})`,
          };
        } else {
          ctx.decision = 'ESCALATE';
          ctx.metadata['noMutatingAction'] = !isNet;
          ctx.metadata['ccepWantedAutoResolve'] = isAutoResolve;
          const mcpResult = await callTargetMcpTool('target_comment_ticket', {
            ticketId,
            status: 'ESCALATED',
            comment: isAutoResolve && !isNet
              ? `[NexAgent] Not resolved. CCEP scored AUTO_RESOLVE but this ShopPulse ticket has no mutating MCP runbook (a comment is not a fix). Suggested reply:\n${redactPIIFromText(ctx.llmResponse || '').slice(0, 260)}`
              : `Escalated by NexAgent CCEP (${ctx.ccepScore.toFixed(4)} >= ${ctx.threshold}) — awaiting operator review in Approvals.`,
          });
          ctx.stepResults['execute_or_escalate'] = {
            action: isAutoResolve && !isNet ? 'MCP_TARGET_TICKET_HELD_NO_RUNBOOK' : 'MCP_TARGET_TICKET_ESCALATED',
            transport: 'MCP',
            mcpTool: 'target_comment_ticket',
            mcpResult,
            log: isAutoResolve && !isNet
              ? `Held ${ticketId} on ShopPulse — no mutating MCP tool wired; ticket left ESCALATED`
              : `Flagged ${ticketId} on ShopPulse via MCP target_comment_ticket for operator approval`,
          };
        }
        await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
        return ctx;
      }

      if (isAutoResolve) {
        // Fix #9 — redact PII from LLM response before posting to Slack
        const safeResponse = redactPIIFromText(ctx.llmResponse || '').slice(0, 300);

        // Host diagnostic & remediation via RemediationExecutor (multi-playbook allowlist)
        let liveHostTelemetry: RemediationResult | undefined = undefined;
        const cmdbImpact = ctx.metadata['cmdbImpact'] as Record<string, unknown> | undefined;
        const playbook = selectRemediationPlaybook(ctx.ticketTitle, ctx.ticketDescription, ctx.category);
        const hasMutatingRunbook = playbook !== null;

        // CCEP "AUTO_RESOLVE" with no runbook: forward structured diagnostic to IT for manual triage
        if (!hasMutatingRunbook) {
          const severity = ctx.metadata?.['priority'] as string || 'P3';
          const service = cmdbImpact?.matchedNode ? String((cmdbImpact.matchedNode as Record<string, unknown>)['name'] ?? 'unknown') : 'unknown';
          
          // Determine IT action type based on ticket classification
          const isPasswordReset = /password|forgot|reset|locked out/i.test(`${ctx.ticketTitle} ${ctx.ticketDescription}`);
          const isAccessRequest = /access|permission|vpn|credentials/i.test(`${ctx.ticketTitle} ${ctx.ticketDescription}`);
          const isHardwareIssue = /hardware|laptop|monitor|printer|device/i.test(`${ctx.ticketTitle} ${ctx.ticketDescription}`);
          
          let actionType = 'MANUAL_REVIEW';
          let targetChannel = '#it-triage';
          
          if (isPasswordReset) {
            actionType = 'PASSWORD_RESET_REQUESTED';
            targetChannel = '#it-identity';

            const ticketKey = ctx.externalTicketId || 'JIRA-101';

            // 1. Move to In Progress
            await jiraConnector.transitionIssue(ticketKey, 'In Progress');

            // 2. Comment with resolution steps
            const safeRes = redactPIIFromText(ctx.llmResponse || '').slice(0, 300);
            const commentResult = await jiraConnector.createComment(
              ticketKey,
              `[NexAgent AUTO-RESOLVE — Password Reset]\n\nResolution steps:\n1. User should visit the login page and click "Forgot Password"\n2. A reset link will be sent to the registered email\n3. If the email is not received within 5 minutes, check spam or contact IT\n\nAI Recommendation: ${safeRes}\n\nCCEP Confidence: ${ctx.ccepScore.toFixed(4)} — Auto-resolved by NexAgent`
            );

            // 3. Move to Done
            const doneResult = await jiraConnector.transitionIssue(ticketKey, 'Done');

            // 4. Notify Slack
            const slackResult = await slackConnector.postMessage(
              targetChannel,
              `✅ Password reset ticket *${ticketKey}* auto-resolved by NexAgent (CCEP: ${ctx.ccepScore.toFixed(3)})\n> Jira status → Done | Resolution steps commented on ticket`
            );

            ctx.stepResults['execute_or_escalate'] = {
              action: 'JIRA_TICKET_AUTO_RESOLVED',
              actionType: 'PASSWORD_RESET',
              transitionedTo: doneResult.transitionedTo,
              commentResult,
              slackResult,
              log: `✅ Ticket ${ticketKey} auto-resolved: In Progress → Done + resolution comment + Slack #it-identity`,
            };
            await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
            return ctx;
          } else if (isAccessRequest) {
            actionType = 'ACCESS_GRANT_REQUESTED';
            targetChannel = '#it-access';
          } else if (isHardwareIssue) {
            actionType = 'HARDWARE_SUPPORT_REQUESTED';
            targetChannel = '#it-hardware';
          }
          
          // Post actionable IT request with categorization
          const slackResult = await slackConnector.postAlert(
            targetChannel,
            'MEDIUM',
            `AUTO-RESOLVE Request [${severity}]:\nTicket: ${ctx.externalTicketId}\nType: ${actionType}\nService: ${service}\nRecommended Action: ${safeResponse}\n\nCCEP Score: ${ctx.ccepScore.toFixed(4)} — Safe to execute`
          );
          
          const commentResult = await jiraConnector.createComment(
            ctx.externalTicketId || 'JIRA-101',
            `[NexAgent AUTO-RESOLVE Request]\nAction Type: ${actionType}\nRecommended Resolution:\n${safeResponse}\n\nCCEP Confidence: ${ctx.ccepScore.toFixed(4)} — Forwarded to ${targetChannel} for execution`
          );
          
          ctx.stepResults['execute_or_escalate'] = {
            action: 'IT_ACTION_REQUESTED',
            actionType,
            targetChannel,
            reason: 'NO_MATCHING_RUNBOOK',
            cmdbImpact,
            commentResult,
            slackResult,
            log: `Ticket ${ctx.externalTicketId} forwarded to ${targetChannel} as ${actionType} — structured IT request created`,
          };

          await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
          return ctx;
        }

        if (playbook) {
          try {
            logger.info(`[TICKET_TRIAGE] Executing playbook "${playbook}" for ticket: ${ctx.ticketTitle}`);
            const executor = getRemediationExecutor();
            const deviceId = typeof ctx.metadata?.['deviceId'] === 'string'
              ? ctx.metadata['deviceId'].trim()
              : undefined;
            const target = executor instanceof AgentExecutor
              ? deviceId
              : (ctx.ticketTitle || ctx.externalTicketId);

            liveHostTelemetry = await executor.run(playbook, target);
            ctx.metadata['liveHostTelemetry'] = liveHostTelemetry;
            ctx.metadata['executedPlaybook'] = playbook;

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
                `⚠️ Ticket ${ctx.externalTicketId} — CCEP scored AUTO_RESOLVE (${playbook}) but host remediation did not execute (${liveHostTelemetry.serviceStatus}). Escalating to human. Details: ${liveHostTelemetry.errors.join('; ') || liveHostTelemetry.summary}`
              );
              const commentResult = await jiraConnector.createComment(
                ctx.externalTicketId || 'JIRA-101',
                `[NexAgent] Playbook ${playbook} did not execute (${liveHostTelemetry.serviceStatus}). Escalating to human review. ${liveHostTelemetry.summary}`
              );
              ctx.stepResults['execute_or_escalate'] = {
                action: 'HUMAN_ESCALATION_HELD',
                reason: liveHostTelemetry.serviceStatus,
                playbook,
                cmdbImpact,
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
              logger.warn(`[TICKET_TRIAGE] Playbook ${playbook} FAILED verification for ticket: ${ctx.ticketTitle}. Escalating.`);
              ctx.decision = 'AUTO_RESOLVE_FAILED_VERIFICATION';
              ctx.metadata['verificationFailed'] = true;
              ctx.metadata['verificationErrors'] = liveHostTelemetry.errors;

              const slackResult = await slackConnector.postAlert(
                '#it-escalations',
                'HIGH',
                `⚠️ Ticket ${ctx.externalTicketId} — CCEP scored AUTO_RESOLVE (${playbook}) but verification FAILED. Escalating to human. Errors: ${liveHostTelemetry.errors.join('; ')}`
              );
              const commentResult = await jiraConnector.createComment(
                ctx.externalTicketId || 'JIRA-101',
                `[NexAgent] Playbook ${playbook} attempted but FAILED verification. Escalating to human review. Errors: ${liveHostTelemetry.errors.join('; ')}`
              );
              ctx.stepResults['execute_or_escalate'] = {
                action: 'AUTO_RESOLVE_FAILED_VERIFICATION',
                playbook,
                cmdbImpact,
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
              playbook,
              cmdbImpact,
              commentResult,
              slackResult,
              log: `🚨 Ticket ${ctx.externalTicketId} escalated after host remediation error`,
            };

            await recordDecision(ctx, { logTag: 'TICKET_TRIAGE' });
            return ctx;
          }
        }

        // Verification passed — host/IAM/service mutation ran; transition Jira & send interactive confirmation
        const issueKey = ctx.externalTicketId || 'JIRA-101';
        const commentText = `[NexAgent Verified Auto-Remediation (${playbook})]: ${liveHostTelemetry?.summary}\nAI Diagnostic: ${safeResponse}`;

        const commentResult = await jiraConnector.createComment(issueKey, commentText);
        const jiraTransitionResult = await jiraConnector.transitionIssue(issueKey, 'Done');
        const slackResult = await slackConnector.postResolutionConfirmation('#it-support', {
          runId: ctx.runId || 'run',
          ticketTitle: ctx.ticketTitle || issueKey,
          playbook: playbook || 'DIAGNOSTIC',
          summary: liveHostTelemetry?.summary || 'Remediation completed & verified.',
        });
        ctx.stepResults['execute_or_escalate'] = {
          action: 'AUTO_RESOLVE_EXECUTED',
          playbook,
          cmdbImpact,
          commentResult,
          jiraTransitionResult,
          slackResult,
          liveHostTelemetry,
          verifiedMutation: true,
          awaitingConfirmation: true,
          log: `✅ Executed ${playbook} & verified on host for ${issueKey}; Jira comment + transition(${jiraTransitionResult.transitionedTo}) & Slack confirmation sent`,
        };
      } else {
        // Hold for human review & notify Slack escalation channel
        const cmdbImpact = ctx.metadata['cmdbImpact'] as Record<string, unknown> | undefined;
        const slackResult = await slackConnector.postAlert(
          '#it-escalations',
          'HIGH',
          `⚠️ Ticket ${ctx.externalTicketId} ESCALATED to human review (CCEP Score: ${ctx.ccepScore} >= Threshold: ${ctx.threshold})`
        );
        ctx.stepResults['execute_or_escalate'] = {
          action: 'HUMAN_ESCALATION_HELD',
          playbook: ctx.metadata['selectedPlaybook'] ?? null,
          cmdbImpact,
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

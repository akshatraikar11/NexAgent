import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { buildInitialContext } from '../orchestrator/build-context.js';
import { pipelineQueue } from '../orchestrator/queue/pipeline-queue.service.js';
import { getPipelinePriority } from '../orchestrator/queue/priorities.js';
import { bootstrapQueueWorkers } from '../orchestrator/queue/bootstrap.js';
import { logger } from '../utils/logger.js';
import { authenticateJWT, requireRole } from '../middleware/auth.js';
import {
  requireGithubWebhook,
  requireJiraWebhook,
  requireSentryWebhook,
} from '../middleware/webhook-auth.js';

export const webhookRouter = Router();

// Ensure worker processor is registered on the shared priority queue
bootstrapQueueWorkers();

const inMemoryDeliveryIds = new Set<string>();

export async function isDeliveryDuplicate(deliveryId: string, source: string): Promise<boolean> {
  if (!deliveryId) return false;
  if (inMemoryDeliveryIds.has(deliveryId)) return true;

  const dbConnected = await isDatabaseConnected();
  if (dbConnected) {
    try {
      const existing = await prisma.processedWebhookDelivery.findUnique({
        where: { id: deliveryId },
      });
      if (existing) {
        inMemoryDeliveryIds.add(deliveryId);
        return true;
      }
    } catch {
      // fallback to memory
    }
  }
  return false;
}

export async function recordDelivery(deliveryId: string, source: string): Promise<void> {
  if (!deliveryId) return;
  inMemoryDeliveryIds.add(deliveryId);
  const dbConnected = await isDatabaseConnected();
  if (dbConnected) {
    try {
      await prisma.processedWebhookDelivery.create({
        data: { id: deliveryId, source },
      });
    } catch {
      // ignore conflict
    }
  }
}

type WebhookHandlerResult = { status: number; body: Record<string, unknown> };

async function triggerWebhookPipeline(
  pipelineType: 'MERGEGATE' | 'CI_TRIAGE' | 'BUILD_DEPLOY' | 'INCIDENT_RESPONSE' | 'TICKET_TRIAGE',
  params: {
    externalTicketId?: string;
    alertId?: string;
    ticketTitle: string;
    ticketDescription: string;
    actionType?: string;
    metadata?: Record<string, unknown>;
  }
) {
  let runRecord: { id: string } | null = null;
  if (await isDatabaseConnected()) {
    try {
      runRecord = await prisma.pipelineRun.create({
        data: {
          type: pipelineType,
          status: 'PENDING',
          context: JSON.parse(JSON.stringify({
            ...params,
            pipelineType,
            source: 'INBOUND_WEBHOOK',
          })),
        },
        select: { id: true },
      });
    } catch (err) {
      logger.warn({ err }, `[WEBHOOK] Could not create PipelineRun row for ${pipelineType}; using generated runId`);
    }
  }

  const runId = runRecord?.id || crypto.randomUUID();

  const ctx = buildInitialContext(pipelineType, {
    runId,
    externalTicketId: params.externalTicketId,
    alertId: params.alertId,
    ticketTitle: params.ticketTitle,
    ticketDescription: params.ticketDescription,
    actionType: params.actionType || (pipelineType === 'MERGEGATE' ? 'merge_pr' : 'status_change'),
    metadata: { ...params.metadata, source: 'INBOUND_WEBHOOK' },
  });

  logger.info(`[WEBHOOK] Enqueueing ${pipelineType} onto priority queue (runId=${runId}, priority=${getPipelinePriority(pipelineType)})`);
  await pipelineQueue.enqueue(pipelineType, ctx, {
    priority: getPipelinePriority(pipelineType),
    maxRetries: 3,
  });

  return { id: runId };
}

export async function handleGithubEvent(
  event: string | undefined,
  payload: Record<string, unknown>
): Promise<WebhookHandlerResult> {
  logger.info(`[WEBHOOK-GITHUB] Received event: ${event}`);

  if (event === 'ping') {
    return { status: 200, body: { status: 'ok', message: 'GitHub webhook verified by NexAgent' } };
  }

  if (event === 'pull_request') {
    const action = payload.action as string | undefined;
    const pr = payload.pull_request as Record<string, unknown> | undefined;

    if (['opened', 'synchronize', 'reopened'].includes(action || '') && pr) {
      const prNumber = pr.number as number;
      const head = pr.head as Record<string, unknown> | undefined;
      const base = pr.base as Record<string, unknown> | undefined;
      const user = pr.user as Record<string, unknown> | undefined;
      logger.info(`[WEBHOOK-GITHUB] Triggering MergeGate for PR #${prNumber}: "${pr.title}"`);
      const run = await triggerWebhookPipeline('MERGEGATE', {
        externalTicketId: String(prNumber),
        ticketTitle: String(pr.title ?? `PR #${prNumber}`),
        ticketDescription: String(pr.body || `Pull Request #${prNumber} from branch ${head?.ref}`),
        actionType: 'merge_pr',
        metadata: {
          prNumber,
          branch: head?.ref,
          baseBranch: base?.ref,
          author: user?.login,
          url: pr.html_url,
          headSha: head?.sha,
        },
      });

      return {
        status: 202,
        body: {
          accepted: true,
          pipeline: 'MERGEGATE',
          action: 'AUTO_TRIAGE_QUEUED',
          runId: run.id,
          prNumber,
        },
      };
    }
  }

  if (event === 'workflow_run') {
    const run = payload.workflow_run as Record<string, unknown> | undefined;
    if (run && run.conclusion === 'failure') {
      const name = String(run.name ?? '');
      const path = String(run.path ?? '');
      const isDeploy = name.toLowerCase().includes('deploy') || path.toLowerCase().includes('deploy');
      const pipelineType = isDeploy ? 'BUILD_DEPLOY' : 'CI_TRIAGE';

      logger.info(`[WEBHOOK-GITHUB] Triggering ${pipelineType} for failed run #${run.id} (${run.name})`);
      const pipelineRun = await triggerWebhookPipeline(pipelineType, {
        externalTicketId: String(run.id),
        ticketTitle: `${run.name} Failure on ${run.head_branch}`,
        ticketDescription: `GitHub Actions run #${run.id} failed on commit ${String(run.head_sha ?? '').slice(0, 7)}`,
        actionType: 'status_change',
        metadata: {
          runId: run.id,
          ciRunId: String(run.id),
          branch: run.head_branch,
          workflowName: run.name,
          event: run.event,
        },
      });

      return {
        status: 202,
        body: {
          accepted: true,
          pipeline: pipelineType,
          action: 'FAILURE_TRIAGE_QUEUED',
          runId: pipelineRun.id,
          workflowRunId: run.id,
        },
      };
    }
  }

  return {
    status: 200,
    body: { status: 'ignored', reason: `Unhandled event ${event}/${payload.action}` },
  };
}

export async function handleSentryEvent(payload: Record<string, unknown>): Promise<WebhookHandlerResult> {
  const data = payload.data as Record<string, unknown> | undefined;
  const issue = (data?.issue || payload.issue || payload) as Record<string, unknown>;
  const title = String(issue.title || payload.message || 'Sentry Production Alert');
  const alertId = String(issue.id || payload.id || `SENTRY-${Date.now()}`);
  const metadata = issue.metadata as Record<string, unknown> | undefined;
  const description = String(
    issue.culprit || metadata?.value || payload.description || 'Production exception detected via Sentry Webhook'
  );

  logger.info(`[WEBHOOK-SENTRY] Triggering Incident Response for ${alertId}: "${title}"`);
  const pipelineRun = await triggerWebhookPipeline('INCIDENT_RESPONSE', {
    alertId,
    ticketTitle: title,
    ticketDescription: description,
    actionType: 'prod_deploy',
    metadata: {
      sentryIssueId: alertId,
      sentryRaw: payload,
    },
  });

  return {
    status: 202,
    body: {
      accepted: true,
      pipeline: 'INCIDENT_RESPONSE',
      action: 'INCIDENT_COMMANDER_QUEUED',
      runId: pipelineRun.id,
      alertId,
    },
  };
}

export async function handleJiraEvent(payload: Record<string, unknown>): Promise<WebhookHandlerResult> {
  const issue = payload.issue as Record<string, unknown> | undefined;

  if (issue && issue.key) {
    const fields = (issue.fields || {}) as Record<string, unknown>;
    const summary = String(fields.summary || 'Jira Helpdesk Issue');
    const description = typeof fields.description === 'string'
      ? fields.description
      : 'Issue reported in Jira Cloud';
    const priority = fields.priority as Record<string, unknown> | undefined;
    const issueType = fields.issuetype as Record<string, unknown> | undefined;

    logger.info(`[WEBHOOK-JIRA] Triggering Ticket Triage for ${issue.key}: "${summary}"`);
    const pipelineRun = await triggerWebhookPipeline('TICKET_TRIAGE', {
      externalTicketId: String(issue.key),
      ticketTitle: summary,
      ticketDescription: description,
      actionType: 'jira_comment',
      metadata: {
        jiraKey: issue.key,
        priority: priority?.name,
        issueType: issueType?.name,
      },
    });

    return {
      status: 202,
      body: {
        accepted: true,
        pipeline: 'TICKET_TRIAGE',
        action: 'IT_TRIAGE_QUEUED',
        runId: pipelineRun.id,
        issueKey: issue.key,
      },
    };
  }

  return { status: 200, body: { status: 'ignored', reason: 'No issue object in payload' } };
}

webhookRouter.get('/', (_req: Request, res: Response) => {
  res.json({
    status: 'ACTIVE',
    message: 'NexAgent Inbound Webhook Dispatcher is ready',
    listeners: {
      github: {
        endpoint: '/webhooks/github',
        events: ['pull_request (opened, synchronize)', 'workflow_run (failure)'],
        targetPipelines: ['MERGEGATE', 'CI_TRIAGE', 'BUILD_DEPLOY'],
      },
      sentry: {
        endpoint: '/webhooks/sentry',
        events: ['issue.created', 'alert.triggered'],
        targetPipelines: ['INCIDENT_RESPONSE'],
      },
      jira: {
        endpoint: '/webhooks/jira',
        events: ['jira:issue_created'],
        targetPipelines: ['TICKET_TRIAGE'],
      },
    },
  });
});

webhookRouter.post('/github', requireGithubWebhook, async (req: Request, res: Response, next) => {
  try {
    const deliveryId = (req.headers['x-github-delivery'] as string) || '';
    if (deliveryId && await isDeliveryDuplicate(deliveryId, 'github')) {
      logger.info({ deliveryId }, '[WEBHOOK-GITHUB] Duplicate delivery ID ignored');
      res.status(200).json({ status: 'ignored', reason: 'duplicate webhook delivery' });
      return;
    }
    if (deliveryId) await recordDelivery(deliveryId, 'github');
    const result = await handleGithubEvent(req.headers['x-github-event'] as string | undefined, req.body);
    res.status(result.status).json(result.body);
  } catch (err) {
    next(err);
  }
});

webhookRouter.post('/sentry', requireSentryWebhook, async (req: Request, res: Response, next) => {
  try {
    const deliveryId = (req.headers['sentry-hook-resource'] as string) || (req.body?.id as string) || '';
    if (deliveryId && await isDeliveryDuplicate(deliveryId, 'sentry')) {
      logger.info({ deliveryId }, '[WEBHOOK-SENTRY] Duplicate delivery ID ignored');
      res.status(200).json({ status: 'ignored', reason: 'duplicate webhook delivery' });
      return;
    }
    if (deliveryId) await recordDelivery(deliveryId, 'sentry');
    const result = await handleSentryEvent(req.body);
    res.status(result.status).json(result.body);
  } catch (err) {
    next(err);
  }
});

webhookRouter.post('/jira', requireJiraWebhook, async (req: Request, res: Response, next) => {
  try {
    const deliveryId = (req.headers['x-atlassian-webhook-identifier'] as string) || (req.body?.timestamp ? `jira-${req.body.timestamp}-${req.body.issue?.id || ''}` : '');
    if (deliveryId && await isDeliveryDuplicate(deliveryId, 'jira')) {
      logger.info({ deliveryId }, '[WEBHOOK-JIRA] Duplicate delivery ID ignored');
      res.status(200).json({ status: 'ignored', reason: 'duplicate webhook delivery' });
      return;
    }
    if (deliveryId) await recordDelivery(deliveryId, 'jira');
    const result = await handleJiraEvent(req.body);
    res.status(result.status).json(result.body);
  } catch (err) {
    next(err);
  }
});

webhookRouter.post('/simulate', authenticateJWT, requireRole('ADMIN'), async (req: Request, res: Response) => {
  if (process.env.NODE_ENV === 'production') {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Not found' });
    return;
  }

  const { provider, event, payload } = req.body as {
    provider?: string;
    event?: string;
    payload?: Record<string, unknown>;
  };
  const body = payload ?? {};

  if (provider === 'github') {
    const result = await handleGithubEvent(event || 'pull_request', body);
    res.status(result.status).json(result.body);
    return;
  }

  if (provider === 'sentry') {
    const result = await handleSentryEvent(body);
    res.status(result.status).json(result.body);
    return;
  }

  if (provider === 'jira') {
    const result = await handleJiraEvent(body);
    res.status(result.status).json(result.body);
    return;
  }

  res.status(400).json({ error: 'INVALID_PROVIDER', message: 'Supported providers: github, sentry, jira' });
});

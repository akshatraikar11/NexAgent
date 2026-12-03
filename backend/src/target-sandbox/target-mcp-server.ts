import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { targetStateService } from './target-state.service.js';
import { logger } from '../utils/logger.js';

function textJson(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  };
}

function createTargetMcpServer(): McpServer {
  const server = new McpServer({
    name: 'shoppulse-target-mcp-server',
    version: '1.1.0',
  });

  server.registerTool(
    'target_get_site_health',
    {
      title: 'Get ShopPulse Live Health',
      description: 'Inspects current storefront health, checkoutApi status, authSso DNS/cache state, and active release.',
      inputSchema: {},
    },
    async () => {
      const snap = targetStateService.getSnapshot();
      return textJson({
        siteHealth: snap.siteHealth,
        services: snap.services,
        deployedRelease: snap.deployedRelease,
      });
    }
  );

  server.registerTool(
    'target_get_ticket',
    {
      title: 'Get Customer Portal Ticket',
      description: 'Fetches a live customer support/IT ticket from the ShopPulse customer portal.',
      inputSchema: { ticketId: z.string().optional() },
    },
    async ({ ticketId }) => textJson(targetStateService.getTicket(ticketId))
  );

  server.registerTool(
    'target_repair_portal_dns_and_close_ticket',
    {
      title: 'Flush SSO DNS Cache & Close Ticket',
      description: 'Flushes stale DNS cache, restores authSso to UP, and closes the support ticket on ShopPulse.',
      inputSchema: { ticketId: z.string(), resolutionSummary: z.string() },
    },
    async ({ ticketId, resolutionSummary }) =>
      textJson(targetStateService.repairPortalDnsAndCloseTicket(ticketId, resolutionSummary))
  );

  server.registerTool(
    'target_comment_ticket',
    {
      title: 'Comment & Update Customer Ticket',
      description: 'Posts a resolution or escalation update directly to the ShopPulse customer ticket.',
      inputSchema: {
        ticketId: z.string(),
        status: z.enum(['RESOLVED', 'ESCALATED']),
        comment: z.string(),
      },
    },
    async ({ ticketId, status, comment }) =>
      textJson(targetStateService.commentAndUpdateTicket(ticketId, status, comment))
  );

  server.registerTool(
    'target_get_incident',
    {
      title: 'Get Live Outage Alert',
      description: 'Fetches live production/staging alert telemetry from ShopPulse.',
      inputSchema: { alertId: z.string().optional() },
    },
    async ({ alertId }) => textJson(targetStateService.getIncident(alertId))
  );

  server.registerTool(
    'target_drain_db_pool_and_restart',
    {
      title: 'Drain DB Pool & Restart Checkout API',
      description: 'Drains exhausted PostgreSQL connections and restarts checkoutApi to recover from 503 outage.',
      inputSchema: { incidentId: z.string(), reason: z.string().optional() },
    },
    async ({ incidentId, reason }) =>
      textJson(targetStateService.drainDbPoolAndRestart(incidentId, reason))
  );

  server.registerTool(
    'target_rollback_deployment',
    {
      title: 'Rollback Production Release',
      description: 'Rolls back a broken ShopPulse release artifact and restores service health.',
      inputSchema: { incidentId: z.string(), reason: z.string().optional() },
    },
    async ({ incidentId, reason }) =>
      textJson(targetStateService.rollbackDeployment(incidentId, reason))
  );

  server.registerTool(
    'target_escalate_incident',
    {
      title: 'Escalate Live Incident',
      description: 'Marks a critical ShopPulse incident as ESCALATED with diagnostic context for SRE approval.',
      inputSchema: { incidentId: z.string(), note: z.string() },
    },
    async ({ incidentId, note }) => textJson(targetStateService.escalateIncident(incidentId, note))
  );

  server.registerTool(
    'target_get_ci_run',
    {
      title: 'Get Live CI Run',
      description: 'Fetches failing CI job logs and test failure details from the ShopPulse repository.',
      inputSchema: { runId: z.string().optional() },
    },
    async ({ runId }) => textJson(targetStateService.getCIRun(runId))
  );

  server.registerTool(
    'target_retry_ci_job',
    {
      title: 'Re-run Flaky CI Job',
      description: 'Triggers a fresh CI job retry on a transient timeout and clears passing status.',
      inputSchema: { runId: z.string() },
    },
    async ({ runId }) => textJson(targetStateService.retryCIJob(runId))
  );

  server.registerTool(
    'target_block_ci_regression',
    {
      title: 'Block PR on Code Regression',
      description: 'Flags linked PR as blocked when CI fails on deterministic code assertions.',
      inputSchema: { runId: z.string(), reason: z.string() },
    },
    async ({ runId, reason }) => textJson(targetStateService.blockCIRegression(runId, reason))
  );

  server.registerTool(
    'target_get_build',
    {
      title: 'Get Live Build & Deploy Status',
      description: 'Fetches build failure logs, environment, and error class from ShopPulse CI/CD.',
      inputSchema: { buildId: z.string().optional() },
    },
    async ({ buildId }) => textJson(targetStateService.getBuild(buildId))
  );

  server.registerTool(
    'target_retry_deploy_build',
    {
      title: 'Retry Transient Build & Promote Release',
      description: 'Retries a transient container/registry build failure and updates deployed release.',
      inputSchema: { buildId: z.string() },
    },
    async ({ buildId }) => textJson(targetStateService.retryDeployBuild(buildId))
  );

  server.registerTool(
    'target_escalate_build',
    {
      title: 'Freeze Broken Build Rollout',
      description: 'Freezes broken config/code build deployment and records escalation warning.',
      inputSchema: { buildId: z.string(), reason: z.string() },
    },
    async ({ buildId, reason }) => textJson(targetStateService.escalateBuild(buildId, reason))
  );

  server.registerTool(
    'target_get_pr',
    {
      title: 'Get Live Pull Request & Diff',
      description: 'Fetches live PR metadata, touched modules, conflict status, and unified diff.',
      inputSchema: { prNumber: z.number().optional() },
    },
    async ({ prNumber }) => textJson(targetStateService.getPR(prNumber))
  );

  server.registerTool(
    'target_merge_pr',
    {
      title: 'Merge Clean PR into Target Branch',
      description: 'Squash-merges a validated PR and publishes the updated ShopPulse release version.',
      inputSchema: { prNumber: z.number() },
    },
    async ({ prNumber }) => textJson(targetStateService.mergePR(prNumber))
  );

  server.registerTool(
    'target_block_pr_conflict',
    {
      title: 'Hold Conflicted or High-Risk PR',
      description: 'Marks conflicted or high-risk PR as BLOCKED and requests senior reviewer audit.',
      inputSchema: {
        prNumber: z.number(),
        reason: z.string(),
        reviewers: z.array(z.string()).optional(),
      },
    },
    async ({ prNumber, reason, reviewers }) =>
      textJson(targetStateService.blockPRConflict(prNumber, reason, reviewers))
  );

  return server;
}

let clientPromise: Promise<Client> | null = null;

async function getTargetMcpClient(): Promise<Client> {
  if (clientPromise) return clientPromise;
  clientPromise = (async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createTargetMcpServer();
    const client = new Client({ name: 'nexagent-target-mcp-client', version: '1.1.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    logger.info('[TARGET-MCP] Connected NexAgent MCP Client <-> ShopPulse McpServer via @modelcontextprotocol/sdk');
    return client;
  })();
  return clientPromise;
}

export async function listTargetMcpTools(): Promise<Array<{ name: string; description?: string }>> {
  const client = await getTargetMcpClient();
  const res = await client.listTools();
  return (res.tools ?? []).map((t) => ({ name: t.name, description: t.description }));
}

export async function callTargetMcpTool<T = Record<string, unknown>>(
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const startedAt = Date.now();
  const siteHealthBefore = targetStateService.computeSiteHealth();
  const client = await getTargetMcpClient();
  const result = await client.callTool({ name: toolName, arguments: args });
  const contentList = Array.isArray(result.content) ? result.content : [];
  const firstText = contentList.find((c): c is { type: 'text'; text: string } => c.type === 'text')?.text ?? '{}';
  const parsed = JSON.parse(firstText) as T;
  const siteHealthAfter = targetStateService.computeSiteHealth();
  const durationMs = Math.max(1, Date.now() - startedAt);

  targetStateService.recordMcpAction({
    toolName,
    args,
    outcome: firstText.slice(0, 200),
    siteHealthBefore,
    siteHealthAfter,
    durationMs,
  });

  logger.info(`[TARGET-MCP] Executed ${toolName} (${durationMs}ms, health: ${siteHealthBefore} -> ${siteHealthAfter})`);
  return parsed;
}

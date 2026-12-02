import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getMCPClient } from './client-factory.js';
import { MOCK_SENTRY_ALERTS, MOCK_SENTRY_DEFAULT, SentryAlertMock } from './mock-data/sentry.mock.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { validateExternalHttpUrl } from '../utils/url-guard.js';
import { FatalError } from '../orchestrator/errors.js';

interface SentryApiIssue {
  id?: string | number;
  shortId?: string;
  title?: string;
  culprit?: string;
  level?: string;
  count?: string | number;
  userCount?: number;
  firstSeen?: string;
  lastSeen?: string;
  metadata?: { value?: string; type?: string; filename?: string };
  project?: { slug?: string; name?: string };
}

interface SentryApiEvent {
  message?: string;
  tags?: Array<{ key: string; value: string }>;
  entries?: Array<{
    type?: string;
    data?: {
      values?: Array<{
        type?: string;
        value?: string;
        stacktrace?: { frames?: Array<{ filename?: string; function?: string; lineNo?: number }> };
      }>;
    };
  }>;
}

function mapSentryLevelToSeverity(level?: string): 'P0' | 'P1' | 'P2' | 'P3' {
  switch ((level || '').toLowerCase()) {
    case 'fatal':
      return 'P0';
    case 'error':
      return 'P1';
    case 'warning':
      return 'P2';
    default:
      return 'P3';
  }
}

function extractStackTrace(issue: SentryApiIssue, latestEvent: SentryApiEvent | null): string {
  const excEntry = latestEvent?.entries?.find((e) => e.type === 'exception');
  const exc = excEntry?.data?.values?.[0];
  if (exc) {
    const frames = (exc.stacktrace?.frames ?? [])
      .slice(-5)
      .reverse()
      .map((f) => `  at ${f.function ?? '<anonymous>'} (${f.filename ?? 'unknown'}:${f.lineNo ?? 0})`)
      .join('\n');
    const head = `${exc.type ?? 'Error'}: ${exc.value ?? issue.title ?? ''}`;
    return frames ? `${head}\n${frames}` : head;
  }
  return issue.metadata?.value || issue.culprit || 'No stacktrace available';
}

/**
 * Sentry Connector
 * Priority:
 *   1. Real Sentry REST API v0 (when MOCK_MODE !== 'true' and SENTRY_AUTH_TOKEN is set)
 *   2. MCP stdio server (when MCP_SENTRY_CMD is set)
 *   3. Mock fixtures
 */
export class SentryMCPConnector {
  private client: Client | null = null;
  private forceFallback: boolean;
  private initPromise: Promise<void> | null = null;

  constructor(forceFallback = false) {
    this.forceFallback = forceFallback;
  }

  private get authToken(): string | undefined {
    return process.env.SENTRY_AUTH_TOKEN?.trim() || undefined;
  }

  private get baseUrl(): string {
    return (process.env.SENTRY_BASE_URL || config.sentryBaseUrl || 'https://sentry.io').replace(/\/$/, '');
  }

  private get safeBaseUrl(): string {
    return validateExternalHttpUrl(this.baseUrl).toString().replace(/\/$/, '');
  }

  private get useRealHttp(): boolean {
    return !this.forceFallback && process.env.MOCK_MODE !== 'true' && !!this.authToken;
  }

  private async ensureConnected(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      if (!this.forceFallback && process.env.MOCK_MODE !== 'true' && !this.useRealHttp) {
        this.client = await getMCPClient('sentry');
      }
    })();
    return this.initPromise;
  }

  private get useMock(): boolean {
    return !this.useRealHttp && (this.forceFallback || process.env.MOCK_MODE === 'true' || !this.client);
  }

  public async parseAlert(alertId: string): Promise<SentryAlertMock> {
    // ── 1. Real Sentry REST API v0 ───────────────────────────────────────────
    if (this.useRealHttp) {
      try {
        const headers = {
          Authorization: `Bearer ${this.authToken}`,
          Accept: 'application/json',
        };
        const encodedId = encodeURIComponent(alertId);
        const safeBase = this.safeBaseUrl;
        const issueRes = await fetch(`${safeBase}/api/0/issues/${encodedId}/`, {
          headers,
          signal: AbortSignal.timeout(8000),
        });
        if (!issueRes.ok) {
          throw new Error(`Sentry issue HTTP ${issueRes.status}`);
        }
        const issue = (await issueRes.json()) as SentryApiIssue;

        let latestEvent: SentryApiEvent | null = null;
        try {
          const eventRes = await fetch(`${safeBase}/api/0/issues/${encodedId}/events/latest/`, {
            headers,
            signal: AbortSignal.timeout(8000),
          });
          if (eventRes.ok) {
            latestEvent = (await eventRes.json()) as SentryApiEvent;
          }
        } catch (evErr) {
          logger.warn({ err: evErr }, `[MCP-SENTRY] Could not fetch latest event for ${alertId}, continuing with issue summary`);
        }

        const tagMap: Record<string, string> = {};
        for (const t of latestEvent?.tags ?? []) {
          if (t.key) tagMap[t.key] = t.value;
        }
        if (issue.userCount !== undefined) {
          tagMap.affectedUsers = String(issue.userCount);
        }
        const envTag = tagMap.environment;
        const serviceTag = tagMap.service;
        const stackSummary = extractStackTrace(issue, latestEvent);
        const baseDescription =
          latestEvent?.message ||
          issue.metadata?.value ||
          (issue.culprit ? `Culprit: ${issue.culprit}` : issue.title || alertId);

        logger.info(`[MCP-SENTRY] Real HTTP: fetched issue ${alertId} from ${safeBase}`);
        return {
          alertId: String(issue.id ?? alertId),
          title: issue.title || issue.metadata?.value || alertId,
          description: stackSummary && stackSummary !== baseDescription
            ? `${baseDescription}\n${stackSummary}`
            : baseDescription,
          severity: mapSentryLevelToSeverity(issue.level),
          service: issue.project?.slug || issue.project?.name || serviceTag || issue.culprit || 'unknown-service',
          environment: envTag || 'production',
          errorCount: Number(issue.count ?? 1),
          firstSeen: issue.firstSeen || new Date().toISOString(),
          tags: tagMap,
        };
      } catch (err) {
        if (err instanceof FatalError) throw err;
        logger.warn({ err }, `[MCP-SENTRY] Real HTTP failed for ${alertId}, falling back`);
      }
    }

    // ── 2. MCP stdio ─────────────────────────────────────────────────────────
    await this.ensureConnected();

    if (this.useMock) {
      logger.warn('[MCP-SENTRY] Using MOCK fallback data');
      return MOCK_SENTRY_ALERTS[alertId] ?? { ...MOCK_SENTRY_DEFAULT, alertId };
    }

    try {
      const response = await this.client!.callTool({
        name: 'get_issue',
        arguments: { issueId: alertId },
      });
      if (response?.content && Array.isArray(response.content) && response.content[0]) {
        return JSON.parse((response.content[0] as { text: string }).text);
      }
      throw new Error('Invalid MCP response format');
    } catch (error) {
      logger.warn({ err: error }, '[MCP-SENTRY] Connection failed, using MOCK fallback');
      return MOCK_SENTRY_ALERTS[alertId] ?? { ...MOCK_SENTRY_DEFAULT, alertId };
    }
  }

  public async listRecentAlerts(limit = 5): Promise<SentryAlertMock[]> {
    if (this.useRealHttp && process.env.SENTRY_ORG) {
      try {
        const org = encodeURIComponent(process.env.SENTRY_ORG.trim());
        const res = await fetch(`${this.safeBaseUrl}/api/0/organizations/${org}/issues/?limit=${limit}`, {
          headers: { Authorization: `Bearer ${this.authToken}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const issues = (await res.json()) as SentryApiIssue[];
          return issues.slice(0, limit).map((issue) => ({
            alertId: String(issue.id ?? ''),
            title: issue.title || 'Sentry Issue',
            description: issue.metadata?.value || issue.culprit || issue.title || '',
            severity: mapSentryLevelToSeverity(issue.level),
            service: issue.project?.slug || issue.project?.name || 'unknown-service',
            environment: 'production',
            errorCount: Number(issue.count ?? 1),
            firstSeen: issue.firstSeen || new Date().toISOString(),
            tags: (issue.userCount !== undefined ? { affectedUsers: String(issue.userCount) } : {}) as Record<string, string>,
          }));
        }
      } catch (err) {
        if (err instanceof FatalError) throw err;
        logger.warn({ err }, '[MCP-SENTRY] Real HTTP listRecentAlerts failed, falling back');
      }
    }

    await this.ensureConnected();
    if (this.useMock) {
      return Object.values(MOCK_SENTRY_ALERTS).slice(0, limit);
    }
    try {
      const response = await this.client!.callTool({ name: 'list_issues', arguments: { limit } });
      if (response?.content && Array.isArray(response.content) && response.content[0]) {
        return JSON.parse((response.content[0] as { text: string }).text);
      }
      return Object.values(MOCK_SENTRY_ALERTS).slice(0, limit);
    } catch {
      return Object.values(MOCK_SENTRY_ALERTS).slice(0, limit);
    }
  }
}

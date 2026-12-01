import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { SlackMCPConnector } from '../../src/mcp/slack.connector.js';
import { SentryMCPConnector } from '../../src/mcp/sentry.connector.js';
import { GitHubMCPConnector, GitHubMergeConflictError } from '../../src/mcp/github.connector.js';
import { JiraMCPConnector } from '../../src/mcp/jira.connector.js';
import { ChromaKBClient } from '../../src/chromadb/client.js';
import { sseManager } from '../../src/sse/manager.js';
import { FatalError, RetryableError } from '../../src/orchestrator/errors.js';
import * as dbModule from '../../src/db/client.js';

describe('Phase 8 — Integrations, TF-IDF Fallback, Error Classification & SSE Cleanup', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  describe('Slack connector fallback & guard', () => {
    it('grep guard: hardcoded personal channel all-akshat does not exist in backend/src', () => {
      const srcDir = path.resolve(__dirname, '..', '..', 'src');
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) out.push(...walk(full));
          else if (entry.name.endsWith('.ts')) out.push(full);
        }
        return out;
      };
      for (const file of walk(srcDir)) {
        expect(fs.readFileSync(file, 'utf-8'), file).not.toContain('all-akshat');
      }
    });

    it('uses SLACK_FALLBACK_CHANNEL when primary channel returns channel_not_found', async () => {
      process.env.MOCK_MODE = 'false';
      process.env.SLACK_BOT_TOKEN = 'xoxb-phase8-test';
      process.env.SLACK_FALLBACK_CHANNEL = 'ops-fallback';

      const fetchMock = vi.fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, ts: '1700000001.1' }), { status: 200 })
        );
      global.fetch = fetchMock as typeof fetch;

      const slack = new SlackMCPConnector(false);
      const res = await slack.postMessage('#missing-channel', 'Test alert');

      expect(res.ok).toBe(true);
      expect(res.channel).toBe('ops-fallback');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('fails delivery loudly when channel_not_found and SLACK_FALLBACK_CHANNEL is unset', async () => {
      process.env.MOCK_MODE = 'false';
      process.env.SLACK_BOT_TOKEN = 'xoxb-phase8-test';
      delete process.env.SLACK_FALLBACK_CHANNEL;

      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), { status: 200 })
      ) as typeof fetch;

      const slack = new SlackMCPConnector(false);
      await expect(slack.postMessage('#missing-channel', 'Test alert')).rejects.toThrow(FatalError);
    });
  });

  describe('Sentry connector REST API v0 & fallback', () => {
    it('fetches issue & latest event via REST API v0 when SENTRY_AUTH_TOKEN is configured', async () => {
      process.env.MOCK_MODE = 'false';
      process.env.SENTRY_AUTH_TOKEN = 'sntrys-phase8-test';
      process.env.SENTRY_BASE_URL = 'https://sentry.example.com';

      const fetchMock = vi.fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              id: '99812',
              title: 'PostgresPoolExhausted: connection timeout',
              culprit: 'src/db/pool.ts',
              level: 'fatal',
              count: '142',
              userCount: 48,
              firstSeen: '2026-01-01T00:00:00Z',
              lastSeen: '2026-01-01T01:00:00Z',
              project: { slug: 'checkout-api' },
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Pool exhaustion in prod',
              tags: [{ key: 'environment', value: 'production' }],
              entries: [
                {
                  type: 'exception',
                  data: {
                    values: [
                      {
                        type: 'PoolError',
                        value: 'No idle connections',
                        stacktrace: { frames: [{ filename: 'pool.ts', function: 'acquire', lineNo: 88 }] },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          )
        );
      global.fetch = fetchMock as typeof fetch;

      const sentry = new SentryMCPConnector(false);
      const alert = await sentry.parseAlert('99812');

      expect(alert.alertId).toBe('99812');
      expect(alert.severity).toBe('P0');
      expect(alert.service).toBe('checkout-api');
      expect(alert.tags.affectedUsers).toBe('48');
      expect(alert.tags.environment).toBe('production');
      expect(alert.description).toContain('PoolError');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://sentry.example.com/api/0/issues/99812/',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer sntrys-phase8-test' }),
        })
      );
    });

    it('falls back cleanly to mock fixture when Sentry REST request fails', async () => {
      process.env.MOCK_MODE = 'false';
      process.env.SENTRY_AUTH_TOKEN = 'sntrys-phase8-test';

      global.fetch = vi.fn().mockRejectedValueOnce(new Error('Network down')) as typeof fetch;

      const sentry = new SentryMCPConnector(false);
      const alert = await sentry.parseAlert('INC-8891');
      expect(alert.alertId).toBe('INC-8891');
      expect(alert.severity).toBe('P1');
    });
  });

  describe('ChromaDB TF-IDF cosine degraded search & UUID generation', () => {
    it('ranks semantically relevant docs strictly above unrelated docs and generates unique UUIDs', async () => {
      vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);
      const kb = new ChromaKBClient('http://127.0.0.1:59999');

      const docA = await kb.ingestKBSolution({
        ticketId: 'JIRA-101',
        solutionText: 'Flush local DNS resolver cache and restart RasMan VPN service for laptop connectivity.',
        confidenceAtIngestion: 0.92,
      });
      const docB = await kb.ingestKBSolution({
        ticketId: 'JIRA-202',
        solutionText: 'Refund duplicate invoice charges via Stripe billing reconciliation webhook.',
        confidenceAtIngestion: 0.90,
      });

      expect(docA.kbId).not.toBe(docB.kbId);
      expect(await kb.getBackendStatus()).toBe('fallback');

      const matches = await kb.searchKB('DNS resolver cache flush RasMan VPN connectivity', 20);
      expect(matches.length).toBeGreaterThanOrEqual(2);
      const vpnMatch = matches.find((m) => m.id === docA.kbId)!;
      const billingMatch = matches.find((m) => m.id === docB.kbId)!;

      expect(vpnMatch.score).toBeGreaterThan(billingMatch.score);
      expect(billingMatch.score).toBe(0);
    });
  });

  describe('GitHub/Jira HTTP fail-closed & error classification', () => {
    it('does not fake merge success when real GitHub merge returns HTTP 500 or 422', async () => {
      process.env.MOCK_MODE = 'false';
      process.env.GITHUB_TOKEN = 'ghp_phase8_test';
      process.env.GITHUB_REPO = 'org/repo';

      const gh = new GitHubMCPConnector(false);

      global.fetch = vi.fn().mockResolvedValueOnce(new Response('Internal error', { status: 502 })) as typeof fetch;
      await expect(gh.mergePR(42, 'squash', 'sha-1')).rejects.toThrow(RetryableError);

      global.fetch = vi.fn().mockResolvedValueOnce(new Response('Not mergeable', { status: 422 })) as typeof fetch;
      await expect(gh.mergePR(42, 'squash', 'sha-1')).rejects.toThrow(FatalError);

      global.fetch = vi.fn().mockResolvedValueOnce(new Response('Conflict', { status: 409 })) as typeof fetch;
      await expect(gh.mergePR(42, 'squash', 'sha-1')).rejects.toThrow(GitHubMergeConflictError);
    });

    it('implements real HTTP blockPR with REQUEST_CHANGES and 422 self-PR comment fallback', async () => {
      process.env.MOCK_MODE = 'false';
      process.env.GITHUB_TOKEN = 'ghp_phase8_test';
      process.env.GITHUB_REPO = 'org/repo';

      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response('Cannot request changes on own PR', { status: 422 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: 777 }), { status: 201 }))
        .mockResolvedValueOnce(new Response('[]', { status: 200 }));
      global.fetch = fetchMock as typeof fetch;

      const gh = new GitHubMCPConnector(false);
      const res = await gh.blockPR(99, 'Touched payments/ module');
      expect(res.success).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.github.com/repos/org/repo/pulls/99/reviews',
        expect.any(Object)
      );
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.github.com/repos/org/repo/issues/99/comments',
        expect.any(Object)
      );
    });

    it('classifies Jira 429 rate-limit as RetryableError', async () => {
      process.env.MOCK_MODE = 'false';
      process.env.JIRA_BASE_URL = 'https://example.atlassian.net';
      process.env.JIRA_EMAIL = 'bot@example.com';
      process.env.JIRA_API_TOKEN = 'jira-token';

      global.fetch = vi.fn().mockResolvedValueOnce(new Response('Rate limited', { status: 429 })) as typeof fetch;
      const jira = new JiraMCPConnector(false);
      await expect(jira.createComment('JIRA-101', 'Hello')).rejects.toThrow(RetryableError);
    });
  });

  describe('SSE channel lifecycle cleanup & LLM router honesty guards', () => {
    it('schedules and cleans up SSE channels and omits unused globalChannel', async () => {
      const ssePath = path.resolve(__dirname, '..', '..', 'src', 'sse', 'manager.ts');
      expect(fs.readFileSync(ssePath, 'utf-8')).not.toContain('globalChannel');

      const routerPath = path.resolve(__dirname, '..', '..', 'src', 'llm', 'router.ts');
      const routerSrc = fs.readFileSync(routerPath, 'utf-8');
      expect(routerSrc).toContain('dualModelAgreed: false');

      const runId = `phase8-sse-cleanup-${Date.now()}`;
      sseManager.getOrCreateChannel(runId);
      const countBefore = sseManager.getActiveChannelCount();
      sseManager.scheduleCleanup(runId, 20);
      await new Promise((r) => setTimeout(r, 50));
      expect(sseManager.getActiveChannelCount()).toBeLessThan(countBefore);
    });
  });
});

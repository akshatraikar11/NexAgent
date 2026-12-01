/**
 * Slack Connector — real HTTP Web API + MCP stdio fallback
 *
 * Priority order:
 *   1. Slack Web API (if SLACK_BOT_TOKEN set)
 *   2. MCP stdio server (if MCP_SLACK_CMD set)
 *   3. Mock fixtures
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getMCPClient } from './client-factory.js';
import { createMockSlackResult, SlackMessageMockResult } from './mock-data/slack.mock.js';
import { config } from '../config/index.js';
import { FatalError, RetryableError } from '../orchestrator/errors.js';
import { classifyHttpError, classifyNetworkError } from '../utils/http-retry.js';
import { logger } from '../utils/logger.js';

export class SlackMCPConnector {
  private client: Client | null = null;
  private initPromise: Promise<void> | null = null;
  private forceFallback: boolean;

  constructor(forceFallback = false) {
    this.forceFallback = forceFallback;
  }

  private get token(): string | undefined { return process.env.SLACK_BOT_TOKEN?.trim() || undefined; }
  private get useRealHttp(): boolean {
    return !this.forceFallback && process.env.MOCK_MODE !== 'true' && !!this.token;
  }

  private async ensureConnected(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      if (!this.forceFallback && process.env.MOCK_MODE !== 'true' && !this.useRealHttp) {
        this.client = await getMCPClient('slack');
      }
    })();
    return this.initPromise;
  }

  private async sendSlackHttp(channel: string, text: string): Promise<{ ok: boolean; ts?: string; error?: string }> {
    const res = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel, text }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw classifyHttpError(res.status, 'Slack', 'slack_post', body);
    }
    return (await res.json()) as { ok: boolean; ts?: string; error?: string };
  }

  public async postMessage(channel: string, text: string): Promise<SlackMessageMockResult> {
    // ── Real Slack Web API ─────────────────────────────────────────────────
    if (this.useRealHttp) {
      let targetChannel = process.env.SLACK_DEFAULT_CHANNEL?.trim() || (channel.startsWith('#') ? channel.slice(1) : channel);
      let data: { ok: boolean; ts?: string; error?: string };

      try {
        data = await this.sendSlackHttp(targetChannel, text);
      } catch (err) {
        throw classifyNetworkError(err, 'Slack', 'slack_post');
      }

      if (!data.ok && data.error === 'channel_not_found') {
        const rawFallback = process.env.SLACK_FALLBACK_CHANNEL ?? config.slackFallbackChannel;
        const fallbackChannel = rawFallback.trim().replace(/^#/, '');
        if (!fallbackChannel || fallbackChannel === targetChannel) {
          throw new FatalError(
            `Slack channel "${targetChannel}" not found and SLACK_FALLBACK_CHANNEL is unset`,
            'slack_post'
          );
        }

        logger.warn(`[MCP-SLACK] Channel "${targetChannel}" not found, retrying with configured SLACK_FALLBACK_CHANNEL="${fallbackChannel}"`);
        try {
          data = await this.sendSlackHttp(fallbackChannel, text);
        } catch (err) {
          throw classifyNetworkError(err, 'Slack', 'slack_post');
        }

        if (!data.ok) {
          throw new FatalError(
            `Slack fallback channel "${fallbackChannel}" failed: ${data.error || 'unknown_error'}`,
            'slack_post'
          );
        }
        targetChannel = fallbackChannel;
      } else if (!data.ok) {
        if (data.error === 'ratelimited' || data.error === 'internal_error' || data.error === 'service_unavailable') {
          throw new RetryableError(`Slack API transient error: ${data.error}`, 'slack_post');
        }
        throw new FatalError(`Slack API error: ${data.error || 'unknown_error'}`, 'slack_post');
      }

      logger.info(`[MCP-SLACK] Real HTTP: posted to ${targetChannel} (ts=${data.ts})`);
      return {
        ok: true,
        channel: targetChannel,
        ts: data.ts ?? String(Date.now()),
        message: text,
      };
    }

    // ── MCP stdio ──────────────────────────────────────────────────────────
    await this.ensureConnected();
    if (this.client) {
      try {
        await this.client.callTool({ name: 'post_message', arguments: { channel, message: text } });
        return createMockSlackResult(channel, text);
      } catch (err) {
        logger.warn({ err }, '[MCP-SLACK] MCP stdio failed, using mock');
      }
    }

    return createMockSlackResult(channel, text);
  }

  public async postAlert(channel: string, severity: string, summary: string): Promise<SlackMessageMockResult> {
    const text = `🚨 *[${severity.toUpperCase()} ALERT]* ${summary}`;
    return this.postMessage(channel, text);
  }
}

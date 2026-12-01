import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import * as dbModule from '../../src/db/client.js';
import { chromaKBClient } from '../../src/chromadb/client.js';
import { pipelineQueue } from '../../src/orchestrator/queue/pipeline-queue.service.js';
import { getExecutionModeWarning, warnIfDefaultingToShadow } from '../../src/config/mode-banner.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';

describe('Phase 2 — GET /health & Startup Mode Visibility Banner', () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  beforeEach(() => {
    vi.restoreAllMocks();
    pipelineQueue.clear();
  });

  afterEach(() => {
    pipelineQueue.clear();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('GET /health returns exact public telemetry shape without auth or secrets', async () => {
    process.env.MOCK_MODE = 'true';
    delete process.env.EXECUTION_MODE;
    process.env.GEMINI_API_KEY = 'super-secret-gemini-value';
    process.env.JWT_SECRET = 'super-secret-jwt-value';

    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(true);
    vi.spyOn(chromaKBClient, 'getBackendStatus').mockResolvedValue('fallback');

    pipelineQueue.pauseProcessing();
    await pipelineQueue.enqueue('TICKET_TRIAGE', makeTestCtx({ runId: 'health-q-1' }), { priority: 3 });

    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      db: true,
      kb: 'fallback',
      mockMode: true,
      executionMode: 'auto',
      queueDepth: 1,
      dlqDepth: 0,
    });
    expect(typeof res.body.version).toBe('string');
    expect(res.body.version.length).toBeGreaterThan(0);

    const bodyText = JSON.stringify(res.body);
    expect(bodyText).not.toContain('super-secret-gemini-value');
    expect(bodyText).not.toContain('super-secret-jwt-value');
  });

  it('GET /health reflects degraded DB, live shadow mode, and chroma backend accurately', async () => {
    process.env.MOCK_MODE = 'false';
    delete process.env.EXECUTION_MODE;

    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);
    vi.spyOn(chromaKBClient, 'getBackendStatus').mockResolvedValue('chroma');

    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'DEGRADED',
      db: false,
      kb: 'chroma',
      mockMode: false,
      executionMode: 'shadow',
    });
  });

  it('logs WARN banner when MOCK_MODE!=true and EXECUTION_MODE is unset', () => {
    const warnFn = vi.fn();

    const msg = warnIfDefaultingToShadow({ MOCK_MODE: 'false' }, { warn: warnFn });
    expect(msg).toContain('defaulting to SHADOW: no external side effects');
    expect(warnFn).toHaveBeenCalledTimes(1);
    expect(warnFn.mock.calls[0][0]).toContain('defaulting to SHADOW: no external side effects');
  });

  it('suppresses WARN banner when MOCK_MODE=true or EXECUTION_MODE is explicitly set', () => {
    expect(getExecutionModeWarning({ MOCK_MODE: 'true' })).toBeNull();
    expect(getExecutionModeWarning({ MOCK_MODE: 'false', EXECUTION_MODE: 'shadow' })).toBeNull();
    expect(getExecutionModeWarning({ MOCK_MODE: 'false', EXECUTION_MODE: 'auto' })).toBeNull();
  });
});

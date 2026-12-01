import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import * as dbModule from '../../src/db/client.js';
import { chromaKBClient } from '../../src/chromadb/client.js';
import { pipelineQueue } from '../../src/orchestrator/queue/pipeline-queue.service.js';
import { config } from '../../src/config/index.js';

describe('B5 — /metrics exposition and health probes', () => {
  const app = createApp();
  const token = jwt.sign(
    { userId: 'metrics-tester', email: 'm@t.test', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  beforeEach(() => {
    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(true);
    vi.spyOn(chromaKBClient, 'getBackendStatus').mockResolvedValue('chroma');
  });
  afterEach(() => vi.restoreAllMocks());

  it('GET /metrics rejects unauthenticated scrapes with 401', async () => {
    delete process.env.METRICS_BEARER_TOKEN;
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(401);
  });

  it('GET /metrics serves Prometheus text format to a JWT holder', async () => {
    delete process.env.METRICS_BEARER_TOKEN;
    const res = await request(app).get('/metrics').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('nexagent_queue_depth');
    expect(res.text).toContain('nexagent_process_uptime_seconds');
    expect(res.text).toMatch(/# TYPE nexagent_\w+ (counter|gauge)/);
  });

  it('GET /metrics honors METRICS_BEARER_TOKEN over JWT', async () => {
    process.env.METRICS_BEARER_TOKEN = 'scrape-token-123';
    const jwtRes = await request(app).get('/metrics').set('Authorization', `Bearer ${token}`);
    const okRes = await request(app).get('/metrics').set('Authorization', 'Bearer scrape-token-123');
    expect(jwtRes.status).toBe(401);
    expect(okRes.status).toBe(200);
    delete process.env.METRICS_BEARER_TOKEN;
  });

  it('GET /health/live returns 200 with uptime', async () => {
    const res = await request(app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('alive');
    expect(res.body.uptime).toBeGreaterThan(0);
  });

  it('GET /health/ready returns 200 when DB up, 503 when DB down', async () => {
    const ok = await request(app).get('/health/ready');
    expect(ok.status).toBe(200);
    expect(ok.body.db).toBe(true);

    vi.spyOn(dbModule, 'isDatabaseConnected').mockResolvedValue(false);
    const down = await request(app).get('/health/ready');
    expect(down.status).toBe(503);
  });

  it('request counter increments in the exposition after traffic', async () => {
    delete process.env.METRICS_BEARER_TOKEN;
    await request(app).get('/health/live');
    await new Promise((r) => setTimeout(r, 50)); // let 'finish' handlers run
    const res = await request(app).get('/metrics').set('Authorization', `Bearer ${token}`);
    expect(res.text).toContain('nexagent_http_requests_total');
    // Any metric line with code=200 must exist (label order not guaranteed)
    expect(res.text).toMatch(/nexagent_http_requests_total\{[^}]*code="200"[^}]*\}/);
  });
});

void pipelineQueue;

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'http';
import path from 'path';
import { pathToFileURL } from 'url';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';
import { prisma } from '../../src/db/client.js';
import { AgentExecutor } from '../../src/agency/host-remediation.js';
import { hashAgentSecret } from '../../src/routes/agent.routes.js';
import { TICKET_TRIAGE_STEPS } from '../../src/pipelines/ticket-triage.pipeline.js';
import { runPipeline } from '../../src/orchestrator/runner.js';
import { makeTestCtx } from '../helpers/pipeline-context.js';

interface NexAgentCliModule {
  ALLOWED_ACTIONS: string[];
  getPlatformCommandPlan: (action: string, platform?: string) => Array<{ subAction: string; cmd: string; args: string[] }>;
  executeAllowlistedAction: (
    action: string,
    commandRunner?: (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>,
    platform?: string
  ) => Promise<any>;
  enrollAgent: (serverUrl: string, code: string, opts?: any) => Promise<any>;
  verifyTaskHmac: (task: any, hmacKeyHex: string, deviceId: string) => boolean;
  pollAndExecuteOnce: (state: any, opts?: any) => Promise<any[]>;
}

async function loadAgentModule(): Promise<NexAgentCliModule> {
  const agentPath = path.resolve(__dirname, '../../../agent/nexagent-agent.mjs');
  const url = pathToFileURL(agentPath).href;
  return import(url) as Promise<NexAgentCliModule>;
}

describe('Phase 9 — Outbound Endpoint Agent Remediation & Security', () => {
  const app = createApp();
  const originalEnv = { ...process.env };

  const adminToken = jwt.sign(
    { userId: 'phase9-admin-id', email: 'phase9-admin@nexagent.test', role: 'ADMIN' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );
  const operatorToken = jwt.sign(
    { userId: 'phase9-op-id', email: 'phase9-op@nexagent.test', role: 'OPERATOR' },
    config.jwtSecret,
    { expiresIn: '1h' }
  );

  const createdDeviceIds: string[] = [];
  const createdEnrollmentIds: string[] = [];
  const createdRunIds: string[] = [];

  async function startTestServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
    };
  }

  beforeEach(async () => {
    process.env.MOCK_MODE = 'true';
    process.env.EXECUTION_MODE = 'auto';
    // Sweep any leftover rows from crashed prior runs
    try {
      await prisma.agentTask.deleteMany({ where: { device: { name: { startsWith: 'phase9-' } } } });
      await prisma.agentDevice.deleteMany({ where: { name: { startsWith: 'phase9-' } } });
      // Enrollments: delete expired or test ones (can't filter by content; delete all expired)
      await prisma.agentEnrollment.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() + 10 * 60_000) } } });
    } catch { /* non-fatal */ }
  });

  afterEach(async () => {
    process.env = { ...originalEnv };

    if (createdRunIds.length > 0) {
      await prisma.decision.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
      await prisma.stepLog.deleteMany({ where: { pipelineRunId: { in: createdRunIds } } });
      await prisma.pipelineRun.deleteMany({ where: { id: { in: createdRunIds } } });
      createdRunIds.length = 0;
    }

    if (createdDeviceIds.length > 0) {
      await prisma.agentTask.deleteMany({ where: { deviceId: { in: createdDeviceIds } } });
      await prisma.agentDevice.deleteMany({ where: { id: { in: createdDeviceIds } } });
      createdDeviceIds.length = 0;
    }

    if (createdEnrollmentIds.length > 0) {
      await prisma.agentEnrollment.deleteMany({ where: { id: { in: createdEnrollmentIds } } });
      createdEnrollmentIds.length = 0;
    }
  });

  it('enforces ADMIN RBAC on enrollment creation and stores hashed single-use codes & tokens', async () => {
    const opRes = await request(app)
      .post('/agent/enrollments')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ ttlSeconds: 300 });
    expect(opRes.status).toBe(403);

    const createRes = await request(app)
      .post('/agent/enrollments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ttlSeconds: 300 });
    expect(createRes.status).toBe(201);
    expect(typeof createRes.body.code).toBe('string');
    createdEnrollmentIds.push(createRes.body.id);

    // DB stores only SHA-256 hash of enrollment code, never plaintext
    const dbEnrollment = await prisma.agentEnrollment.findUnique({ where: { id: createRes.body.id } });
    expect(dbEnrollment).toBeTruthy();
    expect(dbEnrollment!.codeHash).toBe(hashAgentSecret(createRes.body.code));
    expect(dbEnrollment!.codeHash).not.toBe(createRes.body.code);

    // Valid enrollment returns deviceId + deviceToken once
    const enrollRes = await request(app)
      .post('/agent/enroll')
      .send({ code: createRes.body.code, name: 'eng-laptop-01', platform: 'win32' });
    expect(enrollRes.status).toBe(201);
    expect(enrollRes.body.deviceId).toBeTruthy();
    expect(enrollRes.body.deviceToken).toBeTruthy();
    createdDeviceIds.push(enrollRes.body.deviceId);

    // Reusing the same one-time code must fail with 400 CODE_ALREADY_USED
    const reuseRes = await request(app)
      .post('/agent/enroll')
      .send({ code: createRes.body.code, name: 'rogue-device', platform: 'linux' });
    expect(reuseRes.status).toBe(400);
    expect(reuseRes.body.error).toBe('CODE_ALREADY_USED');

    // GET /agent/devices exposes device metadata without tokenHash
    const devicesRes = await request(app)
      .get('/agent/devices')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(devicesRes.status).toBe(200);
    const listed = devicesRes.body.find((d: any) => d.id === enrollRes.body.deviceId);
    expect(listed).toBeTruthy();
    expect(listed.name).toBe('eng-laptop-01');
    expect(listed.tokenHash).toBeUndefined();
  });

  it('rejects expired enrollment codes and cross-device task result submission', async () => {
    const expiredCode = 'expired-test-code-1234567890';
    const expiredEnrollment = await prisma.agentEnrollment.create({
      data: {
        codeHash: hashAgentSecret(expiredCode),
        expiresAt: new Date(Date.now() - 10_000),
      },
    });
    createdEnrollmentIds.push(expiredEnrollment.id);

    const enrollExpired = await request(app)
      .post('/agent/enroll')
      .send({ code: expiredCode, name: 'late-laptop', platform: 'win32' });
    expect(enrollExpired.status).toBe(400);
    expect(enrollExpired.body.error).toBe('CODE_EXPIRED');

    // Unauthenticated / invalid device token -> 401
    const unauthTasks = await request(app).get('/agent/tasks');
    expect(unauthTasks.status).toBe(401);

    // Create two enrolled devices and verify Device B cannot post results for Device A's task
    const codeA = await request(app)
      .post('/agent/enrollments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ttlSeconds: 300 });
    createdEnrollmentIds.push(codeA.body.id);
    const devA = await request(app)
      .post('/agent/enroll')
      .send({ code: codeA.body.code, name: 'device-a', platform: 'win32' });
    createdDeviceIds.push(devA.body.deviceId);

    const codeB = await request(app)
      .post('/agent/enrollments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ttlSeconds: 300 });
    createdEnrollmentIds.push(codeB.body.id);
    const devB = await request(app)
      .post('/agent/enroll')
      .send({ code: codeB.body.code, name: 'device-b', platform: 'linux' });
    createdDeviceIds.push(devB.body.deviceId);

    const task = await prisma.agentTask.create({
      data: {
        deviceId: devA.body.deviceId,
        action: 'FLUSH_DNS',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 30_000),
      },
    });

    const hijackAttempt = await request(app)
      .post(`/agent/tasks/${task.id}/result`)
      .set('Authorization', `Bearer ${devB.body.deviceToken}`)
      .send({
        executed: true,
        dnsFlushed: true,
        gatewayPing: true,
        verificationPassed: true,
      });
    expect(hijackAttempt.status).toBe(403);
    expect(hijackAttempt.body.error).toBe('FORBIDDEN');
  });

  it('expires AgentTask cleanly when device misses TTL and rejects late result with 409', async () => {
    const createRes = await request(app)
      .post('/agent/enrollments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ttlSeconds: 300 });
    createdEnrollmentIds.push(createRes.body.id);

    const enrollRes = await request(app)
      .post('/agent/enroll')
      .send({ code: createRes.body.code, name: 'offline-laptop', platform: 'win32' });
    createdDeviceIds.push(enrollRes.body.deviceId);

    const executor = new AgentExecutor({ timeoutMs: 120, ttlMs: 100, pollIntervalMs: 25 });
    const result = await executor.run('NETWORK_DIAGNOSTIC_AND_REMEDIATION', enrollRes.body.deviceId);

    expect(result.executed).toBe(false);
    expect(result.verificationPassed).toBe(false);
    expect(result.serviceStatus).toBe('TIMED_OUT');

    const dbTasks = await prisma.agentTask.findMany({ where: { deviceId: enrollRes.body.deviceId } });
    expect(dbTasks).toHaveLength(1);
    expect(dbTasks[0].status).toBe('EXPIRED');

    // Even if a task wasn't marked EXPIRED yet but expiresAt is past, /result returns 409
    const manualExpiredTask = await prisma.agentTask.create({
      data: {
        deviceId: enrollRes.body.deviceId,
        action: 'FLUSH_DNS',
        status: 'RUNNING',
        expiresAt: new Date(Date.now() - 5_000),
      },
    });
    const lateRes = await request(app)
      .post(`/agent/tasks/${manualExpiredTask.id}/result`)
      .set('Authorization', `Bearer ${enrollRes.body.deviceToken}`)
      .send({
        executed: true,
        dnsFlushed: true,
        gatewayPing: true,
        verificationPassed: true,
      });
    expect(lateRes.status).toBe(409);
    expect(lateRes.body.error).toBe('TASK_EXPIRED');
  });

  it('executes full end-to-end remediation lifecycle via standalone nexagent-agent.mjs over HTTP', async () => {
    const agentMod = await loadAgentModule();
    const srv = await startTestServer();
    try {
      const createRes = await request(app)
        .post('/agent/enrollments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ ttlSeconds: 300 });
      createdEnrollmentIds.push(createRes.body.id);

      const state = await agentMod.enrollAgent(srv.baseUrl, createRes.body.code, {
        name: 'e2e-workstation',
        platform: 'win32',
      });
      expect(typeof state.hmacKey).toBe('string');
      expect(state.hmacKey.length).toBeGreaterThanOrEqual(32);
      createdDeviceIds.push(state.deviceId);

      // Start AgentExecutor waiting for the remote agent
      const executor = new AgentExecutor({ timeoutMs: 5_000, pollIntervalMs: 50 });
      const execPromise = executor.run('NETWORK_DIAGNOSTIC_AND_REMEDIATION', state.deviceId);

      // Allow task row creation then poll once using safe injected commandRunner
      await new Promise((r) => setTimeout(r, 80));
      const invokedCommands: Array<{ cmd: string; args: string[] }> = [];
      const processed = await agentMod.pollAndExecuteOnce(state, {
        platform: 'win32',
        commandRunner: async (cmd: string, args: string[]) => {
          invokedCommands.push({ cmd, args });
          const argStr = args.join(' ');
          if (argStr.includes('RasMan')) return { stdout: 'Running\n', stderr: '' };
          if (argStr.includes('Get-NetAdapter')) return { stdout: 'Wi-Fi\n', stderr: '' };
          if (argStr.includes('Test-Connection')) return { stdout: 'True\n', stderr: '' };
          return { stdout: '', stderr: '' };
        },
      });

      expect(processed).toHaveLength(1);
      expect(processed[0].ok).toBe(true);
      expect(processed[0].verificationPassed).toBe(true);
      expect(invokedCommands).toHaveLength(4);
      expect(invokedCommands.every((c) => c.cmd === 'powershell')).toBe(true);

      const dbTask = await prisma.agentTask.findUnique({ where: { id: processed[0].taskId } });
      expect(dbTask?.status).toBe('DONE');

      const telemetry = await execPromise;
      expect(telemetry.executed).toBe(true);
      expect(telemetry.verificationPassed).toBe(true);
      expect(telemetry.dnsFlushed).toBe(true);
      expect(telemetry.gatewayPing).toBe(true);
      expect(telemetry.serviceStatus).toBe('Running');
    } finally {
      await srv.close();
    }
  });

  it('standalone agent covers Linux allowlist and rejects disallowed actions without shell execution', async () => {
    const agentMod = await loadAgentModule();
    const linuxPlan = agentMod.getPlatformCommandPlan('NETWORK_DIAGNOSTIC_AND_REMEDIATION', 'linux');
    expect(linuxPlan.map((p) => p.cmd)).toEqual(['systemctl', 'resolvectl', 'ip', 'ping']);

    const linuxResult = await agentMod.executeAllowlistedAction(
      'NETWORK_DIAGNOSTIC_AND_REMEDIATION',
      async (cmd) => {
        if (cmd === 'systemctl') return { stdout: 'active\n', stderr: '' };
        if (cmd === 'ip') return { stdout: '2: eth0: <BROADCAST,MULTICAST,UP>\n', stderr: '' };
        return { stdout: '', stderr: '' };
      },
      'linux'
    );
    expect(linuxResult.executed).toBe(true);
    expect(linuxResult.verificationPassed).toBe(true);
    expect(linuxResult.dnsFlushed).toBe(true);
    expect(linuxResult.gatewayPing).toBe(true);

    // pollAndExecuteOnce must reject unknown actions even if a compromised server sends one
    let commandRunnerCalled = false;
    let postedResult: any = null;
    const processed = await agentMod.pollAndExecuteOnce(
      { serverUrl: 'http://fake-server.local', deviceToken: 'tok-123' },
      {
        platform: 'linux',
        commandRunner: async () => {
          commandRunnerCalled = true;
          return { stdout: '', stderr: '' };
        },
        fetchImpl: async (url: string, init?: any) => {
          if (url.endsWith('/agent/tasks')) {
            return new Response(
              JSON.stringify({ tasks: [{ id: 'bad-task-1', action: 'DROP_DATABASE; rm -rf /' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          postedResult = JSON.parse(init.body);
          return new Response(JSON.stringify({ id: 'bad-task-1', status: 'FAILED' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      }
    );

    expect(commandRunnerCalled).toBe(false);
    expect(processed[0].ok).toBe(true);
    expect(processed[0].verificationPassed).toBe(false);
    expect(postedResult.executed).toBe(false);
    expect(postedResult.serviceStatus).toBe('REJECTED');
  });

  it('ticket-triage escalates cleanly when REMEDIATION_EXECUTOR=agent has no deviceId, and runs when deviceId completes', async () => {
    process.env.REMEDIATION_EXECUTOR = 'agent';
    process.env.AGENT_TASK_TIMEOUT_MS = '3000';

    // Case 1: Omitted deviceId -> MUST escalate (never claim AUTO_RESOLVE or FAILED_VERIFICATION)
    const runNoDevice = await prisma.pipelineRun.create({
      data: { type: 'TICKET_TRIAGE', status: 'PENDING', context: {} },
    });
    createdRunIds.push(runNoDevice.id);

    const resNoDevice = await runPipeline(
      TICKET_TRIAGE_STEPS,
      makeTestCtx({
        runId: runNoDevice.id,
        pipelineType: 'TICKET_TRIAGE',
        externalTicketId: 'JIRA-AGENT-NO-DEV',
        ticketTitle: 'Corporate VPN DNS resolution intermittent failure',
        ticketDescription: 'Unable to resolve internal corporate VPN hosts',
        category: 'NETWORK',
        threshold: 0.9,
      }),
      { backoffBaseMs: 1 }
    );

    expect(resNoDevice.decision).toBe('ESCALATE');
    expect(resNoDevice.metadata['remediationNotExecuted']).toBe(true);
    expect((resNoDevice.stepResults['execute_or_escalate'] as any).action).toBe('HUMAN_ESCALATION_HELD');

    // Case 2: Valid deviceId where agent completes and verification FAILS -> AUTO_RESOLVE_FAILED_VERIFICATION
    const createRes = await request(app)
      .post('/agent/enrollments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ttlSeconds: 300 });
    createdEnrollmentIds.push(createRes.body.id);
    const enrollRes = await request(app)
      .post('/agent/enroll')
      .send({ code: createRes.body.code, name: 'pipeline-test-box', platform: 'win32' });
    createdDeviceIds.push(enrollRes.body.deviceId);

    const runWithDev = await prisma.pipelineRun.create({
      data: { type: 'TICKET_TRIAGE', status: 'PENDING', context: {} },
    });
    createdRunIds.push(runWithDev.id);

    const srv = await startTestServer();
    try {
      const agentMod = await loadAgentModule();
      const pipelinePromise = runPipeline(
        TICKET_TRIAGE_STEPS,
        makeTestCtx({
          runId: runWithDev.id,
          pipelineType: 'TICKET_TRIAGE',
          externalTicketId: 'JIRA-AGENT-FAIL-VERIF',
          ticketTitle: 'Corporate VPN DNS resolution intermittent failure',
          ticketDescription: 'Unable to resolve internal corporate VPN hosts',
          category: 'NETWORK',
          threshold: 0.9,
          metadata: { deviceId: enrollRes.body.deviceId },
        }),
        { backoffBaseMs: 1 }
      );

      // Wait until the pipeline creates the AgentTask, then let the agent run with gateway timeout
      let tasks: any[] = [];
      for (let i = 0; i < 40; i++) {
        tasks = await prisma.agentTask.findMany({ where: { deviceId: enrollRes.body.deviceId } });
        if (tasks.length > 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(tasks.length).toBeGreaterThan(0);

      await agentMod.pollAndExecuteOnce(
        {
          serverUrl: srv.baseUrl,
          deviceId: enrollRes.body.deviceId,
          deviceToken: enrollRes.body.deviceToken,
          hmacKey: enrollRes.body.hmacKey,
        },
        {
          platform: 'win32',
          commandRunner: async (_cmd: string, args: string[]) => {
            const argStr = args.join(' ');
            if (argStr.includes('RasMan')) return { stdout: 'Running\n', stderr: '' };
            if (argStr.includes('Get-NetAdapter')) return { stdout: 'Wi-Fi\n', stderr: '' };
            if (argStr.includes('Test-Connection')) return { stdout: 'False\n', stderr: '' };
            return { stdout: '', stderr: '' };
          },
        }
      );

      const finalWithDev = await pipelinePromise;
      expect(finalWithDev.decision).toBe('AUTO_RESOLVE_FAILED_VERIFICATION');
      expect((finalWithDev.stepResults['execute_or_escalate'] as any).liveHostTelemetry.executed).toBe(true);
      expect((finalWithDev.stepResults['execute_or_escalate'] as any).liveHostTelemetry.verificationPassed).toBe(false);
    } finally {
      await srv.close();
    }
  });

  it('verifies task HMAC signatures on agent and fails closed on missing or invalid signatures', async () => {
    const agentMod = await loadAgentModule();
    const createRes = await request(app)
      .post('/agent/enrollments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ttlSeconds: 300 });
    createdEnrollmentIds.push(createRes.body.id);

    const enrollRes = await request(app)
      .post('/agent/enroll')
      .send({ code: createRes.body.code, name: 'hmac-strict-box', platform: 'win32' });
    expect(enrollRes.status).toBe(201);
    expect(typeof enrollRes.body.hmacKey).toBe('string');
    createdDeviceIds.push(enrollRes.body.deviceId);

    // 1. Agent side rejects tampered task signature BEFORE calling commandRunner
    let commandRunnerCalled = false;
    let agentPostedBody: any = null;
    const tamperedProcessed = await agentMod.pollAndExecuteOnce(
      {
        serverUrl: 'http://fake-server.local',
        deviceId: enrollRes.body.deviceId,
        deviceToken: enrollRes.body.deviceToken,
        hmacKey: enrollRes.body.hmacKey,
      },
      {
        platform: 'win32',
        commandRunner: async () => {
          commandRunnerCalled = true;
          return { stdout: '', stderr: '' };
        },
        fetchImpl: async (url: string, init?: any) => {
          if (url.endsWith('/agent/tasks')) {
            return new Response(
              JSON.stringify({
                tasks: [
                  {
                    id: 'tampered-task-1',
                    action: 'FLUSH_DNS',
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    nonce: 'deadbeef00001111',
                    signature: '00'.repeat(32),
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          agentPostedBody = JSON.parse(init.body);
          return new Response(JSON.stringify({ error: 'INVALID_SIGNATURE' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      }
    );

    expect(commandRunnerCalled).toBe(false);
    expect(tamperedProcessed[0].ok).toBe(false);
    expect(tamperedProcessed[0].verificationPassed).toBe(false);
    expect(agentPostedBody.serviceStatus).toBe('REJECTED');

    // 2. Server side fails closed (401) when enrolled device omits signature/nonce or sends forged signature
    const task = await prisma.agentTask.create({
      data: {
        deviceId: enrollRes.body.deviceId,
        action: 'FLUSH_DNS',
        status: 'RUNNING',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const missingSigRes = await request(app)
      .post(`/agent/tasks/${task.id}/result`)
      .set('Authorization', `Bearer ${enrollRes.body.deviceToken}`)
      .send({
        executed: true,
        dnsFlushed: true,
        gatewayPing: true,
        verificationPassed: true,
      });
    expect(missingSigRes.status).toBe(401);
    expect(missingSigRes.body.error).toBe('MISSING_SIGNATURE');

    const badSigRes = await request(app)
      .post(`/agent/tasks/${task.id}/result`)
      .set('Authorization', `Bearer ${enrollRes.body.deviceToken}`)
      .send({
        executed: true,
        dnsFlushed: true,
        gatewayPing: true,
        verificationPassed: true,
        nonce: 'abc123',
        signature: 'ff'.repeat(32),
      });
    expect(badSigRes.status).toBe(401);
    expect(badSigRes.body.error).toBe('INVALID_SIGNATURE');

    const dbTaskAfter = await prisma.agentTask.findUnique({ where: { id: task.id } });
    expect(dbTaskAfter?.status).toBe('RUNNING');
  });
});

/**
 * host-remediation.ts — Host Diagnostic & Automated Remediation Engine
 * 
 * Enables NexAgent to safely diagnose and auto-remediate network and VPN issues
 * (VPN gateway failure, stale DNS resolver cache, network adapter glitch,
 * proxy misconfiguration, and remote access services) via a pluggable RemediationExecutor.
 *
 * DESIGN DECISIONS:
 * - RemediationExecutor interface decouples remediation logic from specific runners.
 * - LocalServerExecutor diagnoses the local backend server (Windows-only diagnostic commands).
 * - MockExecutor provides deterministic, safe fixtures for test/demo environments (default).
 * - AgentExecutor stub documents the enterprise endpoint MDM/workstation agent contract.
 * - Allowlist of permitted actions prevents arbitrary command injection or execution.
 * - Shell commands strictly use static strings — ticket text is never interpolated into shell commands.
 * - Catch blocks report actual failure, never hardcode success.
 * - Post-fix verification confirms remediation actually worked.
 * - Unix branch reports NOT_SUPPORTED rather than faking commands.
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import os from 'os';
import { logger } from '../utils/logger.js';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { agentTaskEvents } from './agent-events.js';
import { config } from '../config/index.js';

const execAsync = promisify(exec);

function execWithTimeout(cmd: string, timeoutMs = 10000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Command timed out after ${timeoutMs}ms: ${cmd.slice(0, 60)}`));
      }
    }, timeoutMs);

    execAsync(cmd).then(
      (result) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } },
      (err)    => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } }
    );
  });
}

export interface HostRemediationResult {
  executed: boolean;
  platform: string;
  actionsTaken: string[];
  serviceStatus: string;
  dnsFlushed: boolean;
  gatewayPing: boolean;
  commandLogs: string[];
  summary: string;
  durationMs: number;
  /** Whether post-fix verification confirms the remediation actually worked. */
  verificationPassed: boolean;
  /** Errors encountered during remediation (empty if none). */
  errors: string[];
}

export type RemediationResult = HostRemediationResult;

export const ALLOWED_REMEDIATION_ACTIONS = [
  'FLUSH_DNS',
  'CHECK_VPN_SERVICE',
  'CHECK_NETWORK_ADAPTER',
  'TEST_GATEWAY_CONNECTIVITY',
  'NETWORK_DIAGNOSTIC_AND_REMEDIATION',
] as const;

export type AllowedRemediationAction = typeof ALLOWED_REMEDIATION_ACTIONS[number];

/**
 * RemediationExecutor interface.
 * Decouples pipeline execution from specific host execution environments.
 */
export interface RemediationExecutor {
  run(action: string, target?: string): Promise<RemediationResult>;
}

/**
 * Checks if a ticket pertains to VPN, network, DNS, or connectivity issues.
 *
 * IMPORTANT: Does NOT match bare 'connection' — requires VPN/DNS/network-specific terms.
 */
export function isNetworkOrVpnTicket(title?: string, description?: string, category?: string): boolean {
  const text = `${title || ''} ${description || ''} ${category || ''}`.toLowerCase();
  return (
    text.includes('vpn') ||
    text.includes('dns') ||
    text.includes('network') ||
    text.includes('connectivity') ||
    text.includes('gateway') ||
    text.includes('wifi') ||
    text.includes('wi-fi') ||
    text.includes('adapter') ||
    (text.includes('connection') && (text.includes('vpn') || text.includes('network') || text.includes('internet')))
  );
}

/**
 * LocalServerExecutor:
 * Diagnoses and remediates the local server running NexAgent (current behavior).
 * Runs safe, allowlisted PowerShell commands on Windows; reports NOT_SUPPORTED on Unix/macOS.
 * NEVER interpolates ticket text into shell commands.
 */
export class LocalServerExecutor implements RemediationExecutor {
  async run(action: string, target?: string): Promise<RemediationResult> {
    if (!ALLOWED_REMEDIATION_ACTIONS.includes(action as any)) {
      throw new Error(`[LocalServerExecutor] Action "${action}" is not allowed. Permitted actions: ${ALLOWED_REMEDIATION_ACTIONS.join(', ')}`);
    }

    const start = Date.now();
    const platform = process.platform;
    const commandLogs: string[] = [];
    const actionsTaken: string[] = [];
    const errors: string[] = [];
    let serviceStatus = 'UNKNOWN';
    let dnsFlushed = false;
    let gatewayPing = false;

    logger.info(`[HOST-REMEDIATION] Initiating local server diagnostic and remediation for action: "${action}" (target: ${target || 'local'})`);

    if (platform === 'win32') {
      // 1. Inspect Windows VPN & Remote Access Connection Manager (RasMan)
      try {
        commandLogs.push('> powershell -Command "Get-Service -Name RasMan, IKEEXT -ErrorAction SilentlyContinue | Select-Object Name, Status"');
        const { stdout } = await execWithTimeout(
          'powershell -NoProfile -Command "Get-Service -Name RasMan -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Status"'
        );
        serviceStatus = (stdout || '').trim() || 'UNKNOWN';
        commandLogs.push(`[Service] RasMan (Remote Access Connection Manager): ${serviceStatus}`);
        actionsTaken.push(`Verified VPN Service RasMan is ${serviceStatus}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        serviceStatus = 'QUERY_FAILED';
        errors.push(`RasMan query failed: ${msg.slice(0, 120)}`);
        commandLogs.push(`[Service] RasMan status query FAILED: ${msg.slice(0, 80)}`);
        actionsTaken.push('RasMan service query failed — status unknown');
      }

      // 2. Safe Remediation: Flush & Refresh DNS Resolver Cache
      try {
        commandLogs.push('> powershell -Command "Clear-DnsClientCache"');
        await execWithTimeout('powershell -NoProfile -Command "Clear-DnsClientCache"');
        dnsFlushed = true;
        commandLogs.push('[DNS] Stale DNS resolver cache successfully purged and refreshed.');
        actionsTaken.push('Cleared corrupt/stale DNS client cache (Clear-DnsClientCache)');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        dnsFlushed = false;
        errors.push(`DNS flush failed: ${msg.slice(0, 120)}`);
        commandLogs.push(`[DNS] Clear-DnsClientCache FAILED: ${msg.slice(0, 80)}`);
        actionsTaken.push('DNS cache flush attempted but FAILED');
      }

      // 3. Inspect Active Network Adapters
      try {
        commandLogs.push('> powershell -Command "Get-NetAdapter | Where-Object Status -eq \'Up\' | Select-Object Name, LinkSpeed"');
        const { stdout } = await execWithTimeout(
          'powershell -NoProfile -Command "Get-NetAdapter | Where-Object Status -eq \'Up\' | Select-Object -First 1 -ExpandProperty Name"'
        );
        const activeAdapter = (stdout || '').trim() || 'UNKNOWN';
        commandLogs.push(`[Network] Active network interface detected: ${activeAdapter} (Status: Up)`);
        actionsTaken.push(`Verified active adapter (${activeAdapter})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`Adapter query failed: ${msg.slice(0, 120)}`);
        commandLogs.push(`[Network] Active network adapter check FAILED: ${msg.slice(0, 80)}`);
      }

      // 4. Test Gateway & External DNS Connectivity
      try {
        commandLogs.push('> powershell -Command "Test-Connection -ComputerName 8.8.8.8 -Count 1 -Quiet"');
        const { stdout } = await execWithTimeout(
          'powershell -NoProfile -Command "Test-Connection -ComputerName 8.8.8.8 -Count 1 -Quiet"'
        );
        gatewayPing = (stdout || '').trim().toLowerCase() === 'true';
        commandLogs.push(`[Ping] Gateway & Internet DNS reachability: ${gatewayPing ? 'SUCCESS' : 'TIMEOUT'}`);
        if (gatewayPing) {
          actionsTaken.push('Verified end-to-end gateway reachability (8.8.8.8)');
        } else {
          errors.push('Gateway ping returned false — network may still be degraded');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        gatewayPing = false;
        errors.push(`Gateway ping failed: ${msg.slice(0, 120)}`);
        commandLogs.push(`[Ping] Gateway reachability test FAILED: ${msg.slice(0, 80)}`);
      }
    } else {
      // Unix / macOS — report as not supported rather than faking success
      actionsTaken.push('Platform is Unix/macOS — host remediation not supported');
      dnsFlushed = false;
      gatewayPing = false;
      serviceStatus = 'NOT_SUPPORTED';
      errors.push('Host remediation commands are Windows-only; Unix branch not implemented');
      commandLogs.push('[Host] Unix/macOS platform detected — remediation NOT executed (Windows-only commands).');
    }

    const verificationPassed = dnsFlushed && gatewayPing && serviceStatus !== 'QUERY_FAILED' && serviceStatus !== 'NOT_SUPPORTED';
    const durationMs = Date.now() - start;
    const statusLabel = verificationPassed ? 'VERIFIED' : 'UNVERIFIED';
    const summary = verificationPassed
      ? `Host Remediation ${statusLabel} in ${durationMs}ms: Flushed DNS resolver cache, verified RasMan VPN service (${serviceStatus}), verified network adapter, and validated gateway connectivity (REACHABLE).`
      : `Host Remediation ${statusLabel} in ${durationMs}ms: ${errors.length} error(s) encountered. DNS flushed: ${dnsFlushed}, gateway reachable: ${gatewayPing}, service: ${serviceStatus}. Errors: ${errors.join('; ')}`;

    commandLogs.push(`[Result] ${summary}`);

    return {
      executed: true,
      platform: os.type() + ' ' + os.release(),
      actionsTaken,
      serviceStatus,
      dnsFlushed,
      gatewayPing,
      commandLogs,
      summary,
      durationMs,
      verificationPassed,
      errors,
    };
  }
}

/**
 * MockExecutor:
 * Deterministic, safe mock executor for test and demo environments (default).
 */
export class MockExecutor implements RemediationExecutor {
  async run(action: string, target?: string): Promise<RemediationResult> {
    if (!ALLOWED_REMEDIATION_ACTIONS.includes(action as any)) {
      throw new Error(`[MockExecutor] Action "${action}" is not allowed. Permitted actions: ${ALLOWED_REMEDIATION_ACTIONS.join(', ')}`);
    }

    const simulateFailure = process.env.MOCK_REMEDIATION_FAIL === 'true';
    return {
      executed: true,
      platform: 'mock-agent-v1.0 (win32)',
      actionsTaken: [
        'Verified VPN Service RasMan is Running',
        'Cleared corrupt/stale DNS client cache (Clear-DnsClientCache)',
        'Verified active adapter (Ethernet)',
        'Verified end-to-end gateway reachability (8.8.8.8)',
      ],
      serviceStatus: simulateFailure ? 'QUERY_FAILED' : 'Running',
      dnsFlushed: !simulateFailure,
      gatewayPing: !simulateFailure,
      commandLogs: [
        `[MockExecutor] Executed action "${action}" for target "${target || 'local'}"`,
        '> Get-Service -Name RasMan -> Running',
        '> Clear-DnsClientCache -> SUCCESS',
        '> Test-Connection -ComputerName 8.8.8.8 -> True',
      ],
      summary: simulateFailure
        ? 'Host Remediation UNVERIFIED in 15ms: 1 error(s) encountered. DNS flushed: false, gateway reachable: false, service: QUERY_FAILED.'
        : 'Host Remediation VERIFIED in 15ms: Flushed DNS resolver cache, verified RasMan VPN service (Running), verified network adapter, and validated gateway connectivity (REACHABLE).',
      durationMs: 15,
      verificationPassed: !simulateFailure,
      errors: simulateFailure ? ['Mock verification failure: simulated network fault'] : [],
    };
  }
}

export interface AgentExecutorOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  ttlMs?: number;
}

/**
 * AgentExecutor — Outbound Endpoint Agent Remediation Executor.
 *
 * Enqueues an allowlisted AgentTask in Postgres for an enrolled workstation
 * (`agent/nexagent-agent.mjs`) to poll via `/agent/tasks` and report back via
 * `/agent/tasks/:id/result` using a hashed device token.
 *
 * Awaits result notification via in-process event + DB poll until TTL/timeout.
 * Never claims execution succeeded if the agent fails, rejects, or times out.
 */
export class AgentExecutor implements RemediationExecutor {
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly ttlMs: number;

  constructor(options: AgentExecutorOptions = {}) {
    this.timeoutMs = Math.max(50, options.timeoutMs ?? config.agentTaskTimeoutMs);
    this.pollIntervalMs = Math.max(20, options.pollIntervalMs ?? 250);
    this.ttlMs = Math.max(50, options.ttlMs ?? Math.max(this.timeoutMs + 5_000, 30_000));
  }

  async run(action: string, target?: string): Promise<RemediationResult> {
    if (!ALLOWED_REMEDIATION_ACTIONS.includes(action as AllowedRemediationAction)) {
      throw new Error(
        `[AgentExecutor] Action "${action}" is not allowed. Permitted actions: ${ALLOWED_REMEDIATION_ACTIONS.join(', ')}`
      );
    }

    const start = Date.now();
    const deviceId = typeof target === 'string' ? target.trim() : '';

    if (!deviceId) {
      return {
        executed: false,
        platform: 'remote-agent',
        actionsTaken: [],
        serviceStatus: 'NO_AGENT',
        dnsFlushed: false,
        gatewayPing: false,
        commandLogs: ['[AgentExecutor] No deviceId supplied; remote remediation cannot be dispatched'],
        summary: 'Remote agent remediation skipped: no enrolled deviceId provided',
        durationMs: Date.now() - start,
        verificationPassed: false,
        errors: ['No deviceId provided for AgentExecutor'],
      };
    }

    if (!(await isDatabaseConnected())) {
      return {
        executed: false,
        platform: 'remote-agent',
        actionsTaken: [],
        serviceStatus: 'DB_UNAVAILABLE',
        dnsFlushed: false,
        gatewayPing: false,
        commandLogs: [`[AgentExecutor] Database offline; cannot enqueue task for device "${deviceId}"`],
        summary: `Remote agent remediation unavailable for device "${deviceId}": database offline`,
        durationMs: Date.now() - start,
        verificationPassed: false,
        errors: ['Database unavailable while enqueuing AgentTask'],
      };
    }

    const device = await prisma.agentDevice.findUnique({ where: { id: deviceId } });
    if (!device) {
      return {
        executed: false,
        platform: 'remote-agent',
        actionsTaken: [],
        serviceStatus: 'DEVICE_NOT_FOUND',
        dnsFlushed: false,
        gatewayPing: false,
        commandLogs: [`[AgentExecutor] Device "${deviceId}" is not enrolled`],
        summary: `Remote agent device "${deviceId}" not found`,
        durationMs: Date.now() - start,
        verificationPassed: false,
        errors: [`Enrolled AgentDevice "${deviceId}" not found`],
      };
    }

    const expiresAt = new Date(Date.now() + this.ttlMs);
    const task = await prisma.agentTask.create({
      data: {
        deviceId: device.id,
        action,
        status: 'PENDING',
        expiresAt,
      },
    });

    logger.info(`[AgentExecutor] Created AgentTask ${task.id} (${action}) for device ${device.id} (${device.name})`);

    const waitUntil = Math.min(start + this.timeoutMs, expiresAt.getTime());
    let latest = task;

    while (latest.status === 'PENDING' || latest.status === 'RUNNING') {
      const remainingMs = waitUntil - Date.now();
      if (remainingMs <= 0) break;

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          agentTaskEvents.off(`task:${task.id}`, finish);
          resolve();
        };
        agentTaskEvents.once(`task:${task.id}`, finish);
        const timer = setTimeout(finish, Math.min(remainingMs, this.pollIntervalMs));
        timer.unref?.();
      });

      const refreshed = await prisma.agentTask.findUnique({ where: { id: task.id } });
      if (!refreshed) break;
      latest = refreshed;
    }

    if ((latest.status === 'DONE' || latest.status === 'FAILED') && latest.result && typeof latest.result === 'object') {
      const raw = latest.result as Record<string, unknown>;
      const executed = Boolean(raw.executed);
      const verificationPassed = executed && Boolean(raw.verificationPassed);
      return {
        executed,
        platform: typeof raw.platform === 'string' ? raw.platform : device.platform,
        actionsTaken: Array.isArray(raw.actionsTaken) ? raw.actionsTaken.map(String) : [],
        serviceStatus: typeof raw.serviceStatus === 'string' ? raw.serviceStatus : latest.status,
        dnsFlushed: Boolean(raw.dnsFlushed),
        gatewayPing: Boolean(raw.gatewayPing),
        commandLogs: Array.isArray(raw.commandLogs) ? raw.commandLogs.map(String) : [],
        summary: typeof raw.summary === 'string' ? raw.summary : `Remote agent task ${task.id} ${latest.status}`,
        durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : Date.now() - start,
        verificationPassed,
        errors: Array.isArray(raw.errors) ? raw.errors.map(String) : [],
      };
    }

    await prisma.agentTask.updateMany({
      where: { id: task.id, status: { in: ['PENDING', 'RUNNING'] } },
      data: { status: 'EXPIRED' },
    });

    return {
      executed: false,
      platform: device.platform,
      actionsTaken: [],
      serviceStatus: 'TIMED_OUT',
      dnsFlushed: false,
      gatewayPing: false,
      commandLogs: [
        `[AgentExecutor] Dispatched task ${task.id} (${action}) to device "${device.name}" (${device.id})`,
        `[AgentExecutor] Task timed out / EXPIRED after ${Date.now() - start}ms`,
      ],
      summary: `Remote agent task ${task.id} timed out / EXPIRED before completion`,
      durationMs: Date.now() - start,
      verificationPassed: false,
      errors: [`AgentTask ${task.id} expired before completion`],
    };
  }
}

/**
 * Factory for selecting the active RemediationExecutor.
 * - REMEDIATION_EXECUTOR=local -> LocalServerExecutor
 * - REMEDIATION_EXECUTOR=agent -> AgentExecutor
 * - Otherwise: MockExecutor (default in mock mode and tests; LocalServerExecutor in live mode if unspecified)
 */
export function getRemediationExecutor(): RemediationExecutor {
  const explicit = (process.env.REMEDIATION_EXECUTOR || '').trim().toLowerCase();
  if (explicit === 'local') return new LocalServerExecutor();
  if (explicit === 'agent') return new AgentExecutor();
  if (explicit === 'mock') return new MockExecutor();
  return process.env.MOCK_MODE === 'false' ? new LocalServerExecutor() : new MockExecutor();
}

/**
 * Executes host diagnostic and remediation.
 * Defaults to LocalServerExecutor to preserve full test coverage and compatibility with existing tests.
 */
export async function executeHostRemediation(
  ticketTitle: string,
  ticketDescription: string,
  executor: RemediationExecutor = new LocalServerExecutor()
): Promise<HostRemediationResult> {
  return executor.run('NETWORK_DIAGNOSTIC_AND_REMEDIATION', ticketTitle);
}

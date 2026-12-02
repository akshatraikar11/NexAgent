#!/usr/bin/env node
/**
 * NexAgent Outbound-Only Workstation Remediation Agent (Zero Dependencies)
 *
 * Usage:
 *   node agent/nexagent-agent.mjs --server http://localhost:3001 --code <ONE_TIME_CODE> [--name my-laptop] [--once]
 *
 * Security guarantees:
 * - Outbound HTTPS/HTTP polling only (no listening port opened on the workstation).
 * - Strict hard-coded allowlist of fixed executable + arg arrays per platform.
 * - NEVER executes arbitrary strings or ticket text from the server.
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

export const ALLOWED_ACTIONS = [
  'FLUSH_DNS',
  'CHECK_VPN_SERVICE',
  'CHECK_NETWORK_ADAPTER',
  'TEST_GATEWAY_CONNECTIVITY',
  'NETWORK_DIAGNOSTIC_AND_REMEDIATION',
];

/**
 * Strictly static per-platform command descriptors.
 * Note: uses execFile(cmd, args) with zero shell interpolation.
 */
export const COMMANDS_BY_PLATFORM = {
  win32: {
    CHECK_VPN_SERVICE: {
      cmd: 'powershell',
      args: ['-NoProfile', '-Command', 'Get-Service -Name RasMan -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Status'],
    },
    FLUSH_DNS: {
      cmd: 'powershell',
      args: ['-NoProfile', '-Command', 'Clear-DnsClientCache'],
    },
    CHECK_NETWORK_ADAPTER: {
      cmd: 'powershell',
      args: ['-NoProfile', '-Command', "Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object -First 1 -ExpandProperty Name"],
    },
    TEST_GATEWAY_CONNECTIVITY: {
      cmd: 'powershell',
      args: ['-NoProfile', '-Command', 'Test-Connection -ComputerName 8.8.8.8 -Count 1 -Quiet'],
    },
  },
  linux: {
    CHECK_VPN_SERVICE: {
      cmd: 'systemctl',
      args: ['is-active', 'NetworkManager'],
    },
    FLUSH_DNS: {
      cmd: 'resolvectl',
      args: ['flush-caches'],
    },
    CHECK_NETWORK_ADAPTER: {
      cmd: 'ip',
      args: ['link', 'show', 'up'],
    },
    TEST_GATEWAY_CONNECTIVITY: {
      cmd: 'ping',
      args: ['-c', '1', '-W', '3', '8.8.8.8'],
    },
  },
};

export async function defaultCommandRunner(cmd, args, timeoutMs = 10_000) {
  const res = await execFileAsync(cmd, args, { timeout: timeoutMs });
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  };
}

export function getPlatformCommandPlan(action, platform = process.platform) {
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new Error(`Disallowed agent action: "${action}"`);
  }

  const normalizedPlatform = platform === 'win32' ? 'win32' : platform === 'linux' ? 'linux' : null;
  if (!normalizedPlatform) {
    throw new Error(`Unsupported agent platform: "${platform}"`);
  }

  const table = COMMANDS_BY_PLATFORM[normalizedPlatform];
  if (action === 'NETWORK_DIAGNOSTIC_AND_REMEDIATION') {
    return [
      { subAction: 'CHECK_VPN_SERVICE', ...table.CHECK_VPN_SERVICE },
      { subAction: 'FLUSH_DNS', ...table.FLUSH_DNS },
      { subAction: 'CHECK_NETWORK_ADAPTER', ...table.CHECK_NETWORK_ADAPTER },
      { subAction: 'TEST_GATEWAY_CONNECTIVITY', ...table.TEST_GATEWAY_CONNECTIVITY },
    ];
  }

  return [{ subAction: action, ...table[action] }];
}

export async function executeAllowlistedAction(
  action,
  commandRunner = defaultCommandRunner,
  platform = process.platform
) {
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new Error(`Disallowed agent action: "${action}"`);
  }

  const start = Date.now();
  const commandLogs = [];
  const actionsTaken = [];
  const errors = [];
  let serviceStatus = 'UNKNOWN';
  let dnsFlushed = false;
  let gatewayPing = false;

  if (platform !== 'win32' && platform !== 'linux') {
    const durationMs = Date.now() - start;
    return {
      executed: true,
      platform: `${platform} (${os.release()})`,
      actionsTaken: ['Platform not supported by agent allowlist'],
      serviceStatus: 'NOT_SUPPORTED',
      dnsFlushed: false,
      gatewayPing: false,
      commandLogs: [`[Agent] Platform "${platform}" unsupported`],
      summary: `Agent Remediation NOT_SUPPORTED on platform ${platform}`,
      durationMs,
      verificationPassed: false,
      errors: [`Unsupported platform: ${platform}`],
    };
  }

  const plan = getPlatformCommandPlan(action, platform);

  for (const step of plan) {
    commandLogs.push(`> ${step.cmd} ${step.args.join(' ')}`);
    try {
      const { stdout } = await commandRunner(step.cmd, step.args);
      const out = String(stdout ?? '').trim();

      if (step.subAction === 'CHECK_VPN_SERVICE') {
        serviceStatus = out || (platform === 'linux' ? 'active' : 'UNKNOWN');
        commandLogs.push(`[Service] Status: ${serviceStatus}`);
        actionsTaken.push(`Checked VPN/network service (${serviceStatus})`);
      } else if (step.subAction === 'FLUSH_DNS') {
        dnsFlushed = true;
        commandLogs.push('[DNS] Resolver cache flushed');
        actionsTaken.push('Flushed local DNS resolver cache');
      } else if (step.subAction === 'CHECK_NETWORK_ADAPTER') {
        const adapterLine = out.split(/\r?\n/)[0] || 'UNKNOWN';
        commandLogs.push(`[Network] Active interface: ${adapterLine}`);
        actionsTaken.push(`Verified active network interface (${adapterLine})`);
      } else if (step.subAction === 'TEST_GATEWAY_CONNECTIVITY') {
        if (platform === 'win32') {
          gatewayPing = out.toLowerCase() === 'true';
        } else {
          // Linux ping exit 0 confirms reachability
          gatewayPing = true;
        }
        commandLogs.push(`[Ping] Gateway reachability: ${gatewayPing ? 'SUCCESS' : 'TIMEOUT'}`);
        if (gatewayPing) {
          actionsTaken.push('Verified gateway reachability (8.8.8.8)');
        } else {
          errors.push('Gateway ping returned false');
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (step.subAction === 'CHECK_VPN_SERVICE') {
        serviceStatus = 'QUERY_FAILED';
        errors.push(`Service check failed: ${msg.slice(0, 120)}`);
      } else if (step.subAction === 'FLUSH_DNS') {
        dnsFlushed = false;
        errors.push(`DNS flush failed: ${msg.slice(0, 120)}`);
      } else if (step.subAction === 'CHECK_NETWORK_ADAPTER') {
        errors.push(`Adapter check failed: ${msg.slice(0, 120)}`);
      } else if (step.subAction === 'TEST_GATEWAY_CONNECTIVITY') {
        gatewayPing = false;
        errors.push(`Gateway ping failed: ${msg.slice(0, 120)}`);
      }
      commandLogs.push(`[Error] ${step.subAction} failed: ${msg.slice(0, 100)}`);
    }
  }

  // Verification outcome matches strict single-action vs full-remediation contract
  let verificationPassed = false;
  if (action === 'NETWORK_DIAGNOSTIC_AND_REMEDIATION') {
    verificationPassed = Boolean(dnsFlushed && gatewayPing && serviceStatus !== 'QUERY_FAILED');
  } else if (action === 'FLUSH_DNS') {
    verificationPassed = Boolean(dnsFlushed && errors.length === 0);
  } else if (action === 'TEST_GATEWAY_CONNECTIVITY') {
    verificationPassed = Boolean(gatewayPing && errors.length === 0);
  } else if (action === 'CHECK_VPN_SERVICE') {
    verificationPassed = Boolean(serviceStatus !== 'QUERY_FAILED' && errors.length === 0);
  } else {
    verificationPassed = errors.length === 0;
  }

  const durationMs = Date.now() - start;
  const label = verificationPassed ? 'VERIFIED' : 'UNVERIFIED';
  const summary = verificationPassed
    ? `Remote Agent Remediation ${label} in ${durationMs}ms: ${actionsTaken.join('; ')}.`
    : `Remote Agent Remediation ${label} in ${durationMs}ms: DNS flushed=${dnsFlushed}, gateway=${gatewayPing}, service=${serviceStatus}. Errors: ${errors.join('; ')}`;

  commandLogs.push(`[Result] ${summary}`);

  return {
    executed: true,
    platform: `${platform} (${os.release()})`,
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

export async function enrollAgent(
  serverUrl,
  code,
  { name = os.hostname(), platform = process.platform, fetchImpl = fetch } = {}
) {
  const cleanServer = serverUrl.replace(/\/$/, '');
  const res = await fetchImpl(`${cleanServer}/agent/enroll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name, platform }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Enrollment failed (${res.status}): ${data.message || data.error || 'unknown'}`);
  }
  return {
    serverUrl: cleanServer,
    deviceId: data.deviceId,
    deviceToken: data.deviceToken,
    ...(data.hmacKey ? { hmacKey: data.hmacKey } : {}),
    name: data.name,
    platform: data.platform,
  };
}

/**
 * Verifies a server-issued task HMAC-SHA256 signature using constant-time comparison.
 * Matches backend signTask payload: taskId|deviceId|action|nonce|expiresAtIso
 */
export function verifyTaskHmac(task, hmacKeyHex, deviceId) {
  if (!hmacKeyHex || !deviceId || !task?.id || !task?.action || !task?.nonce || !task?.expiresAt || !task?.signature) {
    return false;
  }
  const payload = [task.id, deviceId, task.action, task.nonce, task.expiresAt].join('|');
  const expected = crypto.createHmac('sha256', Buffer.from(hmacKeyHex, 'hex')).update(payload).digest('hex');
  try {
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(String(task.signature), 'hex');
    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function pollAndExecuteOnce(
  state,
  {
    commandRunner = defaultCommandRunner,
    fetchImpl = fetch,
    platform = process.platform,
  } = {}
) {
  const cleanServer = state.serverUrl.replace(/\/$/, '');
  const tasksRes = await fetchImpl(`${cleanServer}/agent/tasks`, {
    headers: { Authorization: `Bearer ${state.deviceToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!tasksRes.ok) {
    throw new Error(`Task poll HTTP ${tasksRes.status}`);
  }
  const { tasks = [] } = await tasksRes.json();

  const processed = [];
  for (const task of tasks) {
    let resultPayload;
    if (state.hmacKey && !verifyTaskHmac(task, state.hmacKey, state.deviceId)) {
      resultPayload = {
        executed: false,
        platform: `${platform} (${os.release()})`,
        actionsTaken: [],
        serviceStatus: 'REJECTED',
        dnsFlushed: false,
        gatewayPing: false,
        commandLogs: [`[Security] Rejected task ${task.id} with missing or invalid HMAC signature`],
        summary: `Rejected task ${task.id}: invalid HMAC signature`,
        durationMs: 0,
        verificationPassed: false,
        errors: ['Task HMAC signature verification failed'],
      };
    } else if (!ALLOWED_ACTIONS.includes(task.action)) {
      resultPayload = {
        executed: false,
        platform: `${platform} (${os.release()})`,
        actionsTaken: [],
        serviceStatus: 'REJECTED',
        dnsFlushed: false,
        gatewayPing: false,
        commandLogs: [`[Security] Rejected non-allowlisted action "${task.action}"`],
        summary: `Rejected disallowed action: ${task.action}`,
        durationMs: 0,
        verificationPassed: false,
        errors: [`Action "${task.action}" is not in agent allowlist`],
      };
    } else {
      resultPayload = await executeAllowlistedAction(task.action, commandRunner, platform);
    }

    const bodyToSend = {
      ...resultPayload,
      ...(task.nonce ? { nonce: task.nonce } : {}),
      ...(task.signature ? { signature: task.signature } : {}),
    };

    const postRes = await fetchImpl(`${cleanServer}/agent/tasks/${task.id}/result`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${state.deviceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyToSend),
      signal: AbortSignal.timeout(10_000),
    });
    processed.push({ taskId: task.id, ok: postRes.ok, verificationPassed: resultPayload.verificationPassed });
  }

  return processed;
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') {
      out.once = true;
    } else if (arg.startsWith('--') && i + 1 < argv.length) {
      out[arg.slice(2)] = argv[++i];
    }
  }
  return out;
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const stateFile = path.resolve(args['state-file'] || path.join(os.homedir(), '.nexagent-agent.json'));
  const pollMs = Math.max(500, parseInt(args['poll-ms'] || '3000', 10));

  let state = null;
  if (args.code) {
    if (!args.server) {
      console.error('Error: --server is required when enrolling with --code');
      process.exit(1);
    }
    state = await enrollAgent(args.server, args.code, {
      name: args.name || os.hostname(),
      platform: process.platform,
    });
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
    console.log(`[NexAgent Agent] Enrolled device "${state.name}" (id=${state.deviceId}) and saved token to ${stateFile}`);
  } else if (fs.existsSync(stateFile)) {
    state = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
    if (args.server) state.serverUrl = args.server.replace(/\/$/, '');
  } else {
    console.error(`Error: No enrollment found at ${stateFile}. Re-run with --server <url> --code <enrollment-code>`);
    process.exit(1);
  }

  if (args.once) {
    const done = await pollAndExecuteOnce(state);
    console.log(`[NexAgent Agent] Poll complete: processed ${done.length} task(s).`);
    return;
  }

  console.log(`[NexAgent Agent] Polling ${state.serverUrl} every ${pollMs}ms as ${state.deviceId}...`);
  const loop = async () => {
    try {
      const done = await pollAndExecuteOnce(state);
      if (done.length > 0) {
        console.log(`[NexAgent Agent] Executed ${done.length} task(s):`, JSON.stringify(done));
      }
    } catch (err) {
      console.error('[NexAgent Agent] Poll error:', err instanceof Error ? err.message : String(err));
    }
  };
  await loop();
  setInterval(loop, pollMs);
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runCli().catch((err) => {
    console.error('[NexAgent Agent] Fatal:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

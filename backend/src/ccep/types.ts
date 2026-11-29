/**
 * types.ts — CCEP Execution Mode and Core Pipeline Types
 *
 * EXECUTION_MODE:
 * - 'shadow': Computes and logs the CCEP decision, but performs ZERO external side effects
 *   (no Jira comments/status updates, Slack alerts, PagerDuty incidents, Git merges, or automated retries).
 *   Records shadowOutcome on the Decision entity.
 * - 'auto': Full autonomous execution (current default in mock mode).
 *
 * Default: 'auto' when MOCK_MODE=true (to preserve test/demo functionality); 'shadow' otherwise.
 * Note: Human-approval ('assist') execution is future work and is not implemented.
 */

export type ExecutionMode = 'shadow' | 'auto';

export function getExecutionMode(env: NodeJS.ProcessEnv = process.env): ExecutionMode {
  const explicit = (env.EXECUTION_MODE || '').trim().toLowerCase();
  if (explicit === 'shadow' || explicit === 'auto') {
    return explicit;
  }
  if (explicit !== '') {
    if (env.NODE_ENV === 'test') {
      return env.MOCK_MODE === 'true' ? 'auto' : 'shadow';
    }
    throw new Error(
      `[CONFIG] Invalid EXECUTION_MODE '${env.EXECUTION_MODE}'. Allowed values: shadow, auto.`
    );
  }
  return env.MOCK_MODE === 'true' ? 'auto' : 'shadow';
}


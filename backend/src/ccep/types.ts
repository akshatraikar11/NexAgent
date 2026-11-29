/**
 * types.ts — CCEP Execution Mode and Core Pipeline Types
 *
 * EXECUTION_MODE:
 * - 'shadow': Computes and logs the CCEP decision, but performs ZERO external side effects
 *   (no Jira comments/status updates, Slack alerts, PagerDuty incidents, Git merges, or automated retries).
 *   Records shadowOutcome on the Decision entity.
 * - 'assist': Computes recommendation; side effects only execute after human approval.
 * - 'auto': Full autonomous execution (current default in mock mode).
 *
 * Default: 'auto' when MOCK_MODE=true (to preserve test/demo functionality); 'shadow' otherwise.
 */

export type ExecutionMode = 'shadow' | 'assist' | 'auto';

export function getExecutionMode(env: NodeJS.ProcessEnv = process.env): ExecutionMode {
  const explicit = (env.EXECUTION_MODE || '').trim().toLowerCase();
  if (explicit === 'shadow' || explicit === 'assist' || explicit === 'auto') {
    return explicit as ExecutionMode;
  }
  return env.MOCK_MODE === 'true' ? 'auto' : 'shadow';
}


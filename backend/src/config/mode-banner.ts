/**
 * Evaluates startup execution mode visibility and returns an operator warning
 * when live mode (MOCK_MODE!=true) defaults to SHADOW because EXECUTION_MODE is unset.
 */
export function getExecutionModeWarning(env: NodeJS.ProcessEnv = process.env): string | null {
  const isMock = env.MOCK_MODE === 'true';
  const explicit = (env.EXECUTION_MODE ?? '').trim().toLowerCase();
  if (!isMock && !explicit) {
    return 'LIVE MODE (MOCK_MODE!=true) with EXECUTION_MODE unset — defaulting to SHADOW: no external side effects (Jira, Slack, GitHub, and host remediation calls are bypassed). Set EXECUTION_MODE=auto to enable live side effects.';
  }
  return null;
}

export function warnIfDefaultingToShadow(
  env: NodeJS.ProcessEnv,
  log: { warn: (msg: string) => void }
): string | null {
  const warning = getExecutionModeWarning(env);
  if (warning) {
    log.warn(`[STARTUP] ⚠️  ${warning}`);
  }
  return warning;
}

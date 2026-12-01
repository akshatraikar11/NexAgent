import { RetryableError, FatalError } from '../orchestrator/errors.js';

/**
 * Classifies an unsuccessful HTTP response into RetryableError (429 / 5xx) or FatalError (other 4xx).
 */
export function classifyHttpError(
  status: number,
  service: string,
  stepName: string,
  details?: string
): RetryableError | FatalError {
  const suffix = details ? `: ${details.slice(0, 200)}` : '';
  const msg = `${service} HTTP ${status}${suffix}`;
  if (status === 429 || status >= 500) {
    return new RetryableError(msg, stepName);
  }
  return new FatalError(msg, stepName);
}

/**
 * Wraps transient network/timeout errors (fetch AbortError, TimeoutError, ECONNRESET, ETIMEDOUT)
 * as RetryableError so the orchestrator applies exponential backoff.
 */
export function classifyNetworkError(err: unknown, service: string, stepName: string): Error {
  if (err instanceof RetryableError || err instanceof FatalError) {
    return err;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  if (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    /timeout|timed out|econnreset|econnrefused|etimedout|enotfound|fetch failed|network/i.test(msg)
  ) {
    return new RetryableError(`${service} network error: ${msg}`, stepName);
  }
  return err instanceof Error ? err : new Error(msg);
}

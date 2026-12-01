import { prisma, isDatabaseConnected } from '../db/client.js';
import { CCEPWeights, loadCCEPWeights } from './weights.js';
import { DEFAULT_CCEP_THRESHOLD, DEFAULT_REVERSIBILITY_MAP } from './constants.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

export interface ActivePolicy {
  weights: CCEPWeights;
  threshold: number;
  reversibilityMap: Record<string, number>;
  version: number;
}

const POLICY_TTL_MS = 5_000;

let cachedPolicy: { value: ActivePolicy; fetchedAt: number } | null = null;

function isValidWeights(raw: unknown): raw is CCEPWeights {
  if (!raw || typeof raw !== 'object') return false;
  const w = raw as Record<string, unknown>;
  const nums = [w.w1, w.w2, w.w3, w.w4];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)) {
    return false;
  }
  const sum = (nums as number[]).reduce((acc, v) => acc + v, 0);
  return Math.abs(sum - 1.0) <= 0.05;
}

function normalizeReversibilityMap(raw: unknown): Record<string, number> {
  const base: Record<string, number> = { ...DEFAULT_REVERSIBILITY_MAP };
  if (!raw || typeof raw !== 'object') return base;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
      base[k] = v;
    }
  }
  return base;
}

export function buildFallbackPolicy(): ActivePolicy {
  const envThresh = Number(process.env.CCEP_THRESHOLD ?? config.ccepThreshold);
  const threshold =
    Number.isFinite(envThresh) && envThresh > 0 && envThresh <= 1
      ? envThresh
      : DEFAULT_CCEP_THRESHOLD;
  return {
    weights: loadCCEPWeights(),
    threshold,
    reversibilityMap: { ...DEFAULT_REVERSIBILITY_MAP },
    version: 1,
  };
}

/**
 * Returns the cached policy snapshot synchronously if available, else the fallback policy.
 */
export function getCachedPolicySync(): ActivePolicy {
  if (cachedPolicy) {
    return cachedPolicy.value;
  }
  return buildFallbackPolicy();
}

/**
 * Loads the active CCEP policy (weights, threshold, reversibilityMap, version)
 * from PostgreSQL `Settings` singleton with a 5s TTL cache, gracefully falling
 * back to `weights.json` + `config.ccepThreshold` + defaults when offline/missing.
 */
export async function getActivePolicy(): Promise<ActivePolicy> {
  const now = Date.now();
  if (cachedPolicy && now - cachedPolicy.fetchedAt < POLICY_TTL_MS) {
    return cachedPolicy.value;
  }

  const fallback = buildFallbackPolicy();

  try {
    if (!(await isDatabaseConnected())) {
      cachedPolicy = { value: fallback, fetchedAt: now };
      return fallback;
    }

    const settings = await prisma.settings.findUnique({
      where: { id: 'singleton' },
    });

    if (!settings) {
      cachedPolicy = { value: fallback, fetchedAt: now };
      return fallback;
    }

    const weights = isValidWeights(settings.weights) ? settings.weights : fallback.weights;
    const threshold =
      Number.isFinite(settings.ccepThreshold) && settings.ccepThreshold > 0 && settings.ccepThreshold <= 1
        ? settings.ccepThreshold
        : fallback.threshold;
    const reversibilityMap = normalizeReversibilityMap(settings.reversibilityMap);
    const version =
      typeof (settings as { version?: number }).version === 'number'
        ? (settings as { version: number }).version
        : 1;

    const resolved: ActivePolicy = {
      weights,
      threshold,
      reversibilityMap,
      version,
    };

    cachedPolicy = { value: resolved, fetchedAt: now };
    return resolved;
  } catch (err) {
    logger.warn({ err }, '[CCEP-POLICY] Failed to read Settings from DB; using file/env fallback');
    cachedPolicy = { value: fallback, fetchedAt: now };
    return fallback;
  }
}

export function invalidatePolicyCache(): void {
  cachedPolicy = null;
}

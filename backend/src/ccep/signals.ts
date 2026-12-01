import { prisma } from '../db/client.js';

export const DEFAULT_REVERSIBILITY_MAP: Record<string, number> = {
  slack_notification: 0.1,
  jira_comment: 0.3,
  auto_merge_pr: 0.3, // Reversibility weight: 0.30 (in Git, merges to feature/dev branches are 1-click reversible via git revert without prod deployment risk)
  status_change: 0.5,
  prod_deploy: 1.0,
};

/**
 * Computes calibrated model confidence from dual LLM evaluations
 * If cosine similarity >= 0.85, models agree -> confidence is averaged
 * If cosine similarity < 0.85, models disagree -> average confidence is halved
 */
export function calculateCalibratedConfidence(
  geminiConfidence: number,
  groqConfidence: number,
  cosineSimilarity: number
): { calibratedConfidence: number; dualModelAgreed: boolean } {
  const avgConfidence = (geminiConfidence + groqConfidence) / 2;
  const dualModelAgreed = cosineSimilarity >= 0.85;
  const calibratedConfidence = dualModelAgreed ? avgConfidence : avgConfidence / 2;

  return {
    calibratedConfidence: Number(calibratedConfidence.toFixed(4)),
    dualModelAgreed,
  };
}

/**
 * Fetch category historical error rate from database with Bayesian smoothing.
 *
 * Raw rate: overrideCount / totalDecisions
 * Problem: 1 override on 1 decision = 1.0 — a single click swings a whole category.
 *
 * Smoothed rate: (overrides + α) / (decisions + α + β)
 * With α=1, β=9 (Beta prior implying ~10% base error rate prior mean):
 *   0 overrides,  0 decisions → 1/10 = 0.100 (10.0% unobserved category prior mean)
 *   0 overrides, 10 decisions → 1/20 = 0.050 (5.0% posterior for clean category with 10 decisions)
 *   1 override,   1 decision  → 2/11 = 0.182 (not 1.0)
 *   3 overrides, 13 decisions → 4/23 = 0.174 (demonstrated in demo:flip)
 *   5 overrides, 50 decisions → 6/60 = 0.100
 *
 * This is a standard Bayesian approach (Beta-Binomial conjugate prior).
 */
export const SMOOTHING_ALPHA = 1;  // pseudo-count for overrides (prior successes)
export const SMOOTHING_BETA = 9;   // pseudo-count for non-overrides (prior failures)

export function computeSmoothedErrorRate(overrides: number, totalDecisions: number): number {
  if (totalDecisions <= 0) {
    return Number((SMOOTHING_ALPHA / (SMOOTHING_ALPHA + SMOOTHING_BETA)).toFixed(4));
  }
  const smoothed = (overrides + SMOOTHING_ALPHA) / (totalDecisions + SMOOTHING_ALPHA + SMOOTHING_BETA);
  return Number(smoothed.toFixed(4));
}

/**
 * Recency-Weighted / Time-Decayed Bayesian Error Rate.
 * Uses exponential half-life decay to prevent legacy overrides (e.g. 6 months ago)
 * from permanently skewing CCEP escalation for categories that have since been fixed.
 *
 * Decay factor: lambda = ln(2) / halfLifeDays
 * Weight = exp(-lambda * deltaDays)
 */
export function computeTimeDecayedSmoothedErrorRate(
  overrides: number,
  totalDecisions: number,
  ageInDays: number,
  halfLifeDays = 30,
  priorMean = SMOOTHING_ALPHA / (SMOOTHING_ALPHA + SMOOTHING_BETA),
  strength = SMOOTHING_ALPHA + SMOOTHING_BETA
): number {
  const safePrior = Math.max(0, Math.min(1, priorMean));
  if (totalDecisions <= 0) {
    return Number(safePrior.toFixed(4));
  }
  const lambda = Math.LN2 / halfLifeDays;
  const decayWeight = Math.exp(-lambda * Math.max(0, ageInDays));
  const priorAlpha = safePrior * strength;
  const effectiveOverrides = overrides * decayWeight;
  const effectiveDecisions = totalDecisions * decayWeight;

  const smoothed = (effectiveOverrides + priorAlpha) / (effectiveDecisions + strength);
  return Number(Math.max(0, Math.min(1, smoothed)).toFixed(4));
}

/**
 * Sliding Window Error Rate: computes Bayesian error rate over a bounded window
 * of recent decisions (e.g. past 14 days or last 50 decisions).
 */
export function computeWindowedSmoothedErrorRate(
  decisions: Array<{ isOverride: boolean; timestamp?: Date | string }>,
  windowMs = 14 * 24 * 60 * 60 * 1000,
  priorMean = SMOOTHING_ALPHA / (SMOOTHING_ALPHA + SMOOTHING_BETA),
  strength = SMOOTHING_ALPHA + SMOOTHING_BETA
): number {
  const safePrior = Math.max(0, Math.min(1, priorMean));
  const cutoff = Date.now() - windowMs;
  const inWindow = decisions.filter((d) => {
    if (!d.timestamp) return true;
    const time = new Date(d.timestamp).getTime();
    return time >= cutoff;
  });

  if (inWindow.length === 0) {
    return Number(safePrior.toFixed(4));
  }

  const overrides = inWindow.filter((d) => d.isOverride).length;
  const smoothed = (overrides + safePrior * strength) / (inWindow.length + strength);
  return Number(Math.max(0, Math.min(1, smoothed)).toFixed(4));
}

/**
 * Upserts a Category by name safely (returns null if DB is unavailable).
 */
export async function ensureCategory(name: string, description?: string) {
  if (!name) return null;
  try {
    const { isDatabaseConnected } = await import('../db/client.js');
    if (!(await isDatabaseConnected())) return null;

    return await prisma.category.upsert({
      where: { name },
      update: {},
      create: {
        name,
        description: description || `Auto-registered workflow category: ${name}`,
      },
    });
  } catch {
    return null;
  }
}

const MIN_WINDOWED_DECISIONS = 5;

/**
 * Computes the blended historical error rate for a category:
 *   - Cold-start / offline / insufficient rows: (overrides + priorMean * strength) / (totalDecisions + strength)
 *   - When >= 5 recent Decision rows exist: averages the 14-day sliding window rate
 *     (`computeWindowedSmoothedErrorRate`) and exponential recency-decayed rate
 *     (`computeTimeDecayedSmoothedErrorRate`) computed from actual Decision rows + overrides.
 * Guaranteed bounded in [0, 1].
 */
export async function getBlendedErrorRate(
  categoryIdOrName?: string,
  priorMean = 0.10,
  strength = 10
): Promise<number> {
  const safePrior = Math.max(0, Math.min(1, priorMean));
  if (!categoryIdOrName) {
    return Number(safePrior.toFixed(4));
  }

  try {
    const { isDatabaseConnected } = await import('../db/client.js');
    if (!(await isDatabaseConnected())) {
      return Number(safePrior.toFixed(4));
    }

    const category = await prisma.category.findFirst({
      where: {
        OR: [
          { id: categoryIdOrName },
          { name: categoryIdOrName },
          { name: { equals: categoryIdOrName, mode: 'insensitive' } },
        ],
      },
    });

    if (!category || category.totalDecisions <= 0) {
      return Number(safePrior.toFixed(4));
    }

    const safeTotal = Math.max(0, category.totalDecisions);
    const safeOverrides = Math.max(0, Math.min(safeTotal, category.overrideCount));
    const counterBlended = (safeOverrides + safePrior * strength) / (safeTotal + strength);

    // Check recent Decision rows for windowed & time-decayed evaluation
    try {
      const recentDecisions = await prisma.decision.findMany({
        where: {
          OR: [
            { categoryId: category.id },
            { ticket: { categoryId: category.id } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          createdAt: true,
          humanOverrides: { select: { overriddenAt: true } },
        },
      });

      if (recentDecisions.length >= MIN_WINDOWED_DECISIONS) {
        const windowedRate = computeWindowedSmoothedErrorRate(
          recentDecisions.map((d) => ({
            isOverride: d.humanOverrides.length > 0,
            timestamp: d.createdAt,
          })),
          14 * 24 * 60 * 60 * 1000,
          safePrior,
          strength
        );

        const overriddenRows = recentDecisions.filter((d) => d.humanOverrides.length > 0);
        const nowMs = Date.now();
        const avgOverrideAgeDays = overriddenRows.length > 0
          ? overriddenRows.reduce(
              (sum, d) =>
                sum + Math.max(0, (nowMs - new Date(d.humanOverrides[0].overriddenAt).getTime()) / (24 * 60 * 60 * 1000)),
              0
            ) / overriddenRows.length
          : 0;

        const decayedRate = computeTimeDecayedSmoothedErrorRate(
          safeOverrides,
          safeTotal,
          avgOverrideAgeDays,
          30,
          safePrior,
          strength
        );

        return Number(Math.max(0, Math.min(1, (windowedRate + decayedRate) / 2)).toFixed(4));
      }
    } catch {
      // Fall back safely to counter calculation if Decision query fails
    }

    return Number(Math.max(0, Math.min(1, counterBlended)).toFixed(4));
  } catch {
    return Number(safePrior.toFixed(4));
  }
}

export async function getHistoricalErrorRate(categoryIdOrName?: string): Promise<number> {
  if (!categoryIdOrName) return 0.0;

  try {
    const { isDatabaseConnected } = await import('../db/client.js');
    if (!(await isDatabaseConnected())) {
      return 0.10; // Default historical error rate when DB is offline
    }

    const category = await prisma.category.findFirst({
      where: {
        OR: [
          { id: categoryIdOrName },
          { name: categoryIdOrName },
          { name: { equals: categoryIdOrName, mode: 'insensitive' } },
        ],
      },
    });

    if (!category || category.totalDecisions <= 0) {
      // No decisions yet — return the prior: alpha / (alpha + beta) = 1/10 = 0.10
      return computeSmoothedErrorRate(0, 0);
    }

    const safeOverrides = Math.min(category.overrideCount, category.totalDecisions);
    return computeSmoothedErrorRate(safeOverrides, category.totalDecisions);
  } catch {
    return 0.0;
  }
}

/**
 * Resolve Category record by either id or name.
 */
export async function resolveCategory(categoryIdOrName?: string) {
  if (!categoryIdOrName) return null;
  try {
    const { isDatabaseConnected } = await import('../db/client.js');
    if (!(await isDatabaseConnected())) return null;

    return await prisma.category.findFirst({
      where: {
        OR: [
          { id: categoryIdOrName },
          { name: categoryIdOrName },
          { name: { equals: categoryIdOrName, mode: 'insensitive' } },
        ],
      },
    });
  } catch {
    return null;
  }
}

/**
 * Get action reversibility weight from action type
 */
export function getActionReversibilityWeight(
  actionType: string,
  customMap?: Record<string, number>
): number {
  const map = customMap || DEFAULT_REVERSIBILITY_MAP;
  return map[actionType] ?? 0.5; // Default to medium risk (0.5) if unlisted
}

/**
 * Compute flakiness score for a test by measuring its flip-rate over the last 20 runs.
 * Flip-rate = number of pass→fail or fail→pass transitions / (total runs − 1).
 * Returns 0.5 (unknown/neutral) when fewer than 5 historical runs exist.
 * Falls back to 0.5 on DB error (safe default — does not override LLM opinion).
 */
export async function computeFlakinessScore(testName: string): Promise<number> {
  try {
    const { isDatabaseConnected } = await import('../db/client.js');
    if (!(await isDatabaseConnected())) return 0.5;

    const rows = await prisma.testRunHistory.findMany({
      where: { testName, kind: 'test' },
      orderBy: { runAt: 'desc' },
      take: 20,
      select: { passed: true },
    });

    if (rows.length < 5) return 0.5; // ponytail: neutral until we have signal

    let flips = 0;
    for (let i = 0; i < rows.length - 1; i++) {
      if (rows[i].passed !== rows[i + 1].passed) flips++;
    }
    return Number((flips / (rows.length - 1)).toFixed(4));
  } catch {
    return 0.5;
  }
}

/**
 * Compute transience score for a build workflow+environment pair over the last 20 runs.
 * Transience = fraction of past failures that were followed immediately by a pass
 * (i.e. auto-retry succeeded), indicating the error is transient.
 * Returns 0.5 on < 5 runs or DB error.
 */
export async function computeTransienceScore(workflow: string, environment: string): Promise<number> {
  const testName = `${workflow}:${environment}`;
  try {
    const { isDatabaseConnected } = await import('../db/client.js');
    if (!(await isDatabaseConnected())) return 0.5;

    const rows = await prisma.testRunHistory.findMany({
      where: { testName, kind: 'build' },
      orderBy: { runAt: 'desc' },
      take: 20,
      select: { passed: true },
    });

    if (rows.length < 5) return 0.5;

    // Count failure→pass transitions (failure that resolved on next run = transient)
    let transientFailures = 0;
    let totalFailures = 0;
    for (let i = 0; i < rows.length - 1; i++) {
      if (!rows[i + 1].passed) {
        // rows are newest-first, so rows[i+1] is the older run
        totalFailures++;
        if (rows[i].passed) transientFailures++; // failure followed by success
      }
    }
    if (totalFailures === 0) return 0.1; // no failures → almost certainly not transient infra
    return Number((transientFailures / totalFailures).toFixed(4));
  } catch {
    return 0.5;
  }
}

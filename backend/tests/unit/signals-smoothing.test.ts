import { describe, it, expect } from 'vitest';
import {
  computeSmoothedErrorRate,
  computeTimeDecayedSmoothedErrorRate,
  computeWindowedSmoothedErrorRate,
  SMOOTHING_ALPHA,
  SMOOTHING_BETA,
} from '../../src/ccep/signals.js';

describe('CCEP Bayesian Smoothing — Beta-Binomial Prior (alpha=1, beta=9)', () => {
  it('has alpha=1 and beta=9 reflecting a 10% base error rate prior', () => {
    expect(SMOOTHING_ALPHA).toBe(1);
    expect(SMOOTHING_BETA).toBe(9);
    const prior = SMOOTHING_ALPHA / (SMOOTHING_ALPHA + SMOOTHING_BETA);
    expect(prior).toBe(0.10);
  });

  it('returns exactly prior (0.1000) when totalDecisions is 0', () => {
    const rate = computeSmoothedErrorRate(0, 0);
    expect(rate).toBe(0.1000);
  });

  it('prevents single-override spike from jumping to 1.0 on 1 decision', () => {
    // Without smoothing: 1 / 1 = 1.000 (disastrous single-click flip)
    // With smoothing: (1 + 1) / (1 + 1 + 9) = 2 / 11 = 0.1818
    const smoothed = computeSmoothedErrorRate(1, 1);
    expect(smoothed).toBe(0.1818);
    expect(smoothed).toBeLessThan(0.20);
    expect(smoothed).not.toBe(1.0);
  });

  it('damps 0 overrides on small sample sizes toward prior', () => {
    // 0 overrides on 1 decision: (0 + 1) / (1 + 1 + 9) = 1 / 11 = 0.0909
    const smoothed = computeSmoothedErrorRate(0, 1);
    expect(smoothed).toBe(0.0909);
  });

  it('calculates expected rate for moderate sample size (10 decisions, 1 override)', () => {
    // (1 + 1) / (10 + 1 + 9) = 2 / 20 = 0.1000
    const smoothed = computeSmoothedErrorRate(1, 10);
    expect(smoothed).toBe(0.1000);
  });

  it('converges to empirical rate when sample size is large (N=100)', () => {
    // (20 + 1) / (100 + 1 + 9) = 21 / 110 = 0.1909 (close to 0.20 empirical)
    const smoothed = computeSmoothedErrorRate(20, 100);
    expect(smoothed).toBe(0.1909);

    // (80 + 1) / (100 + 1 + 9) = 81 / 110 = 0.7364
    const smoothedHigh = computeSmoothedErrorRate(80, 100);
    expect(smoothedHigh).toBe(0.7364);
  });

  it('reconciles prior vs posterior in flip demo: 0/10 overrides is 5.0% posterior, prior is 10.0%', () => {
    // Unseen category: 0 decisions -> prior mean = 1/10 = 0.1000 (10.0%)
    expect(computeSmoothedErrorRate(0, 0)).toBe(0.1000);

    // Baseline in flip demo: 10 decisions, 0 overrides -> (0+1)/(10+10) = 1/20 = 0.0500 (5.0%)
    expect(computeSmoothedErrorRate(0, 10)).toBe(0.0500);

    // After 3 overrides on 3 decisions: 13 decisions, 3 overrides -> (3+1)/(13+10) = 4/23 = 0.1739 (17.4%)
    expect(computeSmoothedErrorRate(3, 13)).toBe(0.1739);
  });

  describe('DSA: Time-Decayed & Sliding Window Error Rate', () => {
    it('decays old overrides towards the prior over time', () => {
      // 10 overrides on 20 decisions on day 0: (10 + 1) / (20 + 10) = 11 / 30 = 0.3667
      const freshRate = computeTimeDecayedSmoothedErrorRate(10, 20, 0, 30);
      expect(freshRate).toBe(0.3667);

      // After 30 days (1 half-life), effective counts are halved (5 overrides on 10 decisions):
      // (5 + 1) / (10 + 10) = 6 / 20 = 0.3000
      const monthOldRate = computeTimeDecayedSmoothedErrorRate(10, 20, 30, 30);
      expect(monthOldRate).toBe(0.3000);
      expect(monthOldRate).toBeLessThan(freshRate);

      // After 180 days (6 half-lives), decays strongly back towards the prior (0.1000)
      const halfYearOldRate = computeTimeDecayedSmoothedErrorRate(10, 20, 180, 30);
      expect(halfYearOldRate).toBeCloseTo(0.10, 1);
    });

    it('filters decisions outside sliding window', () => {
      const now = Date.now();
      const decisions = [
        { isOverride: true, timestamp: new Date(now - 30 * 24 * 60 * 60 * 1000) }, // 30 days old (outside 14-day window)
        { isOverride: true, timestamp: new Date(now - 20 * 24 * 60 * 60 * 1000) }, // 20 days old (outside 14-day window)
        { isOverride: false, timestamp: new Date(now - 2 * 24 * 60 * 60 * 1000) }, // 2 days old (inside window)
        { isOverride: false, timestamp: new Date(now - 1 * 24 * 60 * 60 * 1000) }, // 1 day old (inside window)
      ];

      // Only the 2 recent non-overrides should be in the window:
      // (0 + 1) / (2 + 10) = 1 / 12 = 0.0833
      const windowedRate = computeWindowedSmoothedErrorRate(decisions, 14 * 24 * 60 * 60 * 1000);
      expect(windowedRate).toBe(0.0833);
    });
  });
});

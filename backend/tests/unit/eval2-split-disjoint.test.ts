import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { spawnSync } from 'child_process';
import path from 'path';
import {
  SCENARIOS_PATH,
  TEST_SPLIT_IDS_PATH,
  RESULTS_DIR,
  parseCsv,
  loadTestSplitIds,
  selectHeldOutScenarios,
  computeTrainCategoryPriors,
  inferScenarioActionType,
  resolveConditionASignals,
} from '../../scripts/eval_orchestrator_vs_naive.js';
import { DEFAULT_REVERSIBILITY_MAP } from '../../src/ccep/constants.js';

describe('Eval 2 Held-Out Split Disjointness (Item 4)', () => {
  it('eval sample IDs and fitting set IDs (train + val) are strictly disjoint', () => {
    const splitIds = loadTestSplitIds(TEST_SPLIT_IDS_PATH);
    const rows = parseCsv(readFileSync(SCENARIOS_PATH, 'utf-8'));
    const evalSample = selectHeldOutScenarios(rows, splitIds);

    const fittingIds = new Set([...splitIds.trainIds, ...splitIds.valIds]);
    const evalIds = evalSample.map((r) => r.scenario_id);
    const overlap = evalIds.filter((id) => fittingIds.has(id));

    expect(evalSample.length).toBe(splitIds.testCount);
    expect(evalSample.length).toBe(45);
    expect(fittingIds.size).toBe(splitIds.trainCount + splitIds.valCount);
    expect(overlap).toEqual([]);
  });

  it('eval sample has zero duplicate scenario_ids and matches test_split_ids.json', () => {
    const splitIds = loadTestSplitIds(TEST_SPLIT_IDS_PATH);
    const rows = parseCsv(readFileSync(SCENARIOS_PATH, 'utf-8'));
    const evalSample = selectHeldOutScenarios(rows, splitIds);

    const evalIds = evalSample.map((r) => r.scenario_id);
    expect(new Set(evalIds).size).toBe(evalIds.length);
    expect(evalIds).toEqual(splitIds.testIds);
  });

  it('refuses to run live Condition B in MOCK_MODE=true without --use-cache', () => {
    const backendDir = path.resolve(__dirname, '../..');
    const result = spawnSync('npx', ['tsx', 'scripts/eval_orchestrator_vs_naive.ts'], {
      cwd: backendDir,
      env: { ...process.env, MOCK_MODE: 'true' },
      encoding: 'utf-8',
      shell: true,
    });

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain('refusing to publish mock numbers');
  });

  it('computes Condition A priors strictly from TRAIN split with zero test/val leakage', () => {
    const splitIds = loadTestSplitIds(TEST_SPLIT_IDS_PATH);
    const rows = parseCsv(readFileSync(SCENARIOS_PATH, 'utf-8'));

    const baselinePriors = computeTrainCategoryPriors(rows, splitIds.trainIds);
    expect(baselinePriors.trainRowsUsed).toBe(splitIds.trainCount);

    // Deliberately poison ALL val + test rows with extreme values; priors must stay identical
    const nonTrainIds = new Set([...splitIds.valIds, ...splitIds.testIds]);
    const poisonedRows = rows.map((row) =>
      nonTrainIds.has(row.scenario_id)
        ? { ...row, historical_error_rate: '1.0', escalate_label: '1' }
        : row
    );
    const poisonedPriors = computeTrainCategoryPriors(poisonedRows, splitIds.trainIds);

    expect([...poisonedPriors.byCategory.entries()]).toEqual([...baselinePriors.byCategory.entries()]);
    expect(poisonedPriors.fallbackPrior).toBe(baselinePriors.fallbackPrior);
  });

  it('maps Condition A reversibility per scenario action instead of a single constant default', () => {
    const splitIds = loadTestSplitIds(TEST_SPLIT_IDS_PATH);
    const rows = parseCsv(readFileSync(SCENARIOS_PATH, 'utf-8'));
    const evalSample = selectHeldOutScenarios(rows, splitIds);
    const trainPriors = computeTrainCategoryPriors(rows, splitIds.trainIds);

    const revWeights = new Set<number>();
    const actionTypes = new Set<string>();
    for (const row of evalSample) {
      const action = inferScenarioActionType(row.scenario_text, row.category);
      actionTypes.add(action);
      const signals = resolveConditionASignals(row, trainPriors, DEFAULT_REVERSIBILITY_MAP);
      revWeights.add(signals.actionReversibilityWeight);
    }

    expect(actionTypes.size).toBeGreaterThanOrEqual(3);
    expect(revWeights.size).toBeGreaterThanOrEqual(3);
  });

  it('emits valid Eval 3 illustrative simulation JSON holding threshold constant at 0.82', () => {
    const eval3Json = JSON.parse(readFileSync(path.join(RESULTS_DIR, 'eval3_kb_impact.json'), 'utf-8'));
    expect(eval3Json.kind).toBe('illustrative simulation');
    expect(eval3Json.simulation).toBe(true);
    expect(eval3Json.threshold).toBe(0.82);
    expect(eval3Json.before.ratePercent).toBeGreaterThan(0);
    expect(eval3Json.after.ratePercent).toBeGreaterThanOrEqual(eval3Json.before.ratePercent);
  });
});

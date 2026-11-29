import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { spawnSync } from 'child_process';
import path from 'path';
import {
  SCENARIOS_PATH,
  TEST_SPLIT_IDS_PATH,
  parseCsv,
  loadTestSplitIds,
  selectHeldOutScenarios,
} from '../../scripts/eval_orchestrator_vs_naive.js';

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
});

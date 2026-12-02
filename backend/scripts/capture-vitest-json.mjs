// Runs vitest and writes only the JSON reporter output to a file.
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';

const outPath = process.argv[2] || '../docs/evidence/vitest-v1.1.json';
// Use vitest's JS entry directly with --outputFile so Pino logs on stdout never contaminate JSON
const vitestEntry = 'node_modules/vitest/vitest.mjs';
const result = spawnSync(
  process.execPath,
  [vitestEntry, 'run', '--reporter=json', `--outputFile=${outPath}`],
  { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, shell: false }
);

try {
  const parsed = JSON.parse(readFileSync(outPath, 'utf8'));
  console.log(
    `Written ${outPath}: ${parsed.numPassedTests}/${parsed.numTotalTests} tests across ${parsed.numTotalTestSuites} suites`
  );
  if ((result.status ?? 0) !== 0 || (parsed.numFailedTests ?? 0) > 0) {
    console.error(`Vitest reported failures: status=${result.status}, failedTests=${parsed.numFailedTests}`);
    process.exit(result.status || 1);
  }
} catch (e) {
  console.error('JSON read/parse failed:', e.message);
  if (result.stderr) console.error('STDERR:', result.stderr.slice(0, 500));
  process.exit(1);
}

// Runs vitest and writes only the JSON reporter output to a file.
import { spawnSync } from 'child_process';
import { writeFileSync } from 'fs';

const outPath = process.argv[2] || '../docs/evidence/vitest-v1.1.json';
// Use vitest's JS entry directly (works on Windows, no shell script)
const vitestEntry = 'node_modules/vitest/vitest.mjs';
const result = spawnSync(
  process.execPath,
  [vitestEntry, 'run', '--reporter=json'],
  { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, shell: false }
);

// Find the JSON object in stdout (starts with '{')
const stdout = result.stdout || '';
const jsonStart = stdout.indexOf('{');
if (jsonStart === -1) {
  console.error('No JSON found in vitest output');
  console.error('STDERR:', result.stderr?.slice(0, 500));
  process.exit(1);
}
const json = stdout.slice(jsonStart);
try {
  const parsed = JSON.parse(json);
  writeFileSync(outPath, JSON.stringify(parsed, null, 2));
  console.log(`Written ${outPath}: ${parsed.numPassedTests}/${parsed.numTotalTests} tests`);
} catch (e) {
  console.error('JSON parse failed:', e.message);
  process.exit(1);
}

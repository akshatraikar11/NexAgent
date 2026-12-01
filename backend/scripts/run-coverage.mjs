import { spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import path from 'path';

const result = spawnSync(
  process.execPath,
  ['node_modules/vitest/vitest.mjs', 'run', '--coverage'],
  { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, shell: false }
);

// Print stdout (contains the text coverage table)
if (result.stdout) {
  const start = result.stdout.indexOf('Coverage');
  if (start !== -1) process.stdout.write(result.stdout.slice(start, start + 3000));
  else {
    // find any % lines
    const lines = result.stdout.split('\n').filter(l => l.includes('%') || l.includes('All files'));
    console.log(lines.slice(0, 30).join('\n'));
  }
}
if (result.stderr) {
  const errLines = result.stderr.split('\n').filter(l => l.includes('Error') || l.includes('FAIL') || l.includes('ccep') || l.includes('orch'));
  if (errLines.length) console.error(errLines.slice(0, 10).join('\n'));
}

// Try to read coverage summary
const summaryPath = path.resolve('../docs/evidence/coverage/coverage-summary.json');
if (existsSync(summaryPath)) {
  const s = JSON.parse(readFileSync(summaryPath, 'utf-8'));
  const t = s.total;
  console.log(`\nCoverage (included files): stmts=${t.statements.pct}% branches=${t.branches.pct}% funcs=${t.functions.pct}% lines=${t.lines.pct}%`);
} else {
  console.log('coverage-summary.json not found at', summaryPath);
}

process.exit(result.status ?? 0);

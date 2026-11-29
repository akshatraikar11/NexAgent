'use strict';

/**
 * Pre-commit secret scan. Skips with a warning if gitleaks is not installed
 * so local clones without the binary still commit.
 */
const { spawnSync } = require('child_process');

const isWin = process.platform === 'win32';
const locator = spawnSync(isWin ? 'where' : 'which', ['gitleaks'], {
  encoding: 'utf8',
  shell: isWin,
});

if (locator.status !== 0) {
  console.warn(
    '[pre-commit] gitleaks is not installed; skipping staged secret scan. Install from https://github.com/gitleaks/gitleaks'
  );
  process.exit(0);
}

const result = spawnSync('gitleaks', ['protect', '--staged'], {
  stdio: 'inherit',
  shell: isWin,
});

if (result.error) {
  console.warn(
    `[pre-commit] gitleaks could not be started (${result.error.message}); skipping staged secret scan.`
  );
  process.exit(0);
}

process.exit(result.status ?? 1);

/**
 * verify-package.ts — validates the submission archive produced by `git archive`.
 *
 * Fails if the archive:
 *   - contains .env, .env.docker, .env.local, or any .env.* (not .env*.example)
 *   - contains node_modules/, dist/, .next/, __pycache__/, docs/scratch/
 *   - exceeds 50 MB
 *
 * Run: npx tsx scripts/verify-package.ts <archive.zip>
 */
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const archivePath = process.argv[2];
if (!archivePath) {
  console.error('Usage: npx tsx scripts/verify-package.ts <archive.zip>');
  process.exit(1);
}

const absPath = path.resolve(archivePath);
if (!fs.existsSync(absPath)) {
  console.error(`Archive not found: ${absPath}`);
  process.exit(1);
}

// Size check
const stats = fs.statSync(absPath);
const sizeKb = stats.size / 1024;
const sizeMb = sizeKb / 1024;
if (sizeMb > 50) {
  console.error(`FAIL: archive is ${sizeMb.toFixed(1)} MB (limit 50 MB)`);
  process.exit(1);
}
console.log(`  size: ${sizeMb.toFixed(2)} MB — OK`);

// List archive contents (zip format: use unzip -l, fallback to tar)
let listing: string;
try {
  // Try unzip first (available on most platforms)
  listing = execSync(`unzip -l "${absPath}" 2>&1`, { encoding: 'utf-8' });
} catch {
  try {
    listing = execSync(`tar -tf "${absPath}" 2>&1`, { encoding: 'utf-8' });
  } catch (e) {
    console.error('FAIL: could not list archive contents (need unzip or tar):', e);
    process.exit(1);
  }
}

const lines = listing.split('\n').map((l) => l.trim());

const BANNED_EXACT = ['.env', '.env.docker', '.env.local', '.env.production'];
const BANNED_PREFIX = ['node_modules/', 'dist/', '.next/', '__pycache__/', 'docs/scratch/'];
const ENV_PATTERN = /(?:^|\/)\.env(?!.*\.example)(\.[^.]+)?$/;  // .env, .env.*, but NOT .env*.example

const violations: string[] = [];

for (const line of lines) {
  // Extract filename from zip listing or tar listing
  const parts = line.split(/\s+/);
  const entry = parts[parts.length - 1];
  if (!entry || entry === 'Name' || entry === '----') continue;

  const normalized = entry.replace(/\\/g, '/');

  // Check exact banned names
  const basename = normalized.split('/').pop() ?? '';
  if (BANNED_EXACT.includes(basename)) {
    violations.push(`banned file: ${normalized}`);
    continue;
  }

  // Check .env pattern (but allow .env*.example)
  if (ENV_PATTERN.test(normalized)) {
    violations.push(`secret file: ${normalized}`);
    continue;
  }

  // Check banned prefixes
  for (const prefix of BANNED_PREFIX) {
    if (normalized.includes(`/${prefix}`) || normalized.startsWith(prefix)) {
      violations.push(`banned path: ${normalized}`);
      break;
    }
  }
}

if (violations.length > 0) {
  console.error(`\nFAIL: archive contains ${violations.length} banned item(s):`);
  for (const v of violations.slice(0, 20)) {
    console.error(`  - ${v}`);
  }
  if (violations.length > 20) console.error(`  ... and ${violations.length - 20} more`);
  process.exit(1);
}

console.log(`  entries checked — no banned files or directories`);
console.log(`\n✅ verify-package PASSED: ${absPath} (${sizeMb.toFixed(2)} MB)`);

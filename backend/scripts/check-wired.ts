/**
 * check-wired.ts — Enforces Phase 7 "wire or delete" rule.
 * Ensures every module and key architectural component advertised in README.md
 * has at least one non-test runtime importer outside its own file/tests.
 *
 * Run via: `npx tsx scripts/check-wired.ts` (included in `npm run verify` & CI).
 */
import fs from 'fs';
import path from 'path';

interface ModuleCheck {
  name: string;
  targetPath: string; // relative to repo root
  importTokens: string[];
  searchRoots: string[]; // relative to repo root
  readmeRequired?: boolean;
}

const repoRoot = path.resolve(__dirname, '..', '..');

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', 'dist', 'build', '.git', 'coverage'].includes(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function isTestFile(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/');
  return (
    norm.includes('/tests/') ||
    norm.includes('/__tests__/') ||
    norm.endsWith('.test.ts') ||
    norm.endsWith('.test.tsx') ||
    norm.endsWith('.spec.ts') ||
    norm.endsWith('.spec.tsx') ||
    norm.endsWith('check-wired.ts')
  );
}

const README_PATH = path.join(repoRoot, 'README.md');
const readmeText = fs.existsSync(README_PATH) ? fs.readFileSync(README_PATH, 'utf-8') : '';

const CORE_MODULE_CHECKS: ModuleCheck[] = [
  {
    name: 'TrieMatcher',
    targetPath: 'backend/src/utils/trie-matcher.ts',
    importTokens: ['trie-matcher'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'MinHeap',
    targetPath: 'backend/src/utils/min-heap.ts',
    importTokens: ['min-heap'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'DAGPlanner',
    targetPath: 'backend/src/orchestrator/dag.ts',
    importTokens: ['dag.js', '/dag'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'Guardrails Scanner',
    targetPath: 'backend/src/guardrails/scanner.ts',
    importTokens: ['guardrails/scanner'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'Pre-LLM Screen',
    targetPath: 'backend/src/guardrails/pre-llm-screen.ts',
    importTokens: ['pre-llm-screen'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'Langfuse OTel Tracing (withStepSpan)',
    targetPath: 'backend/src/observability/langfuse.ts',
    importTokens: ['observability/langfuse'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'CCEP Policy Cache',
    targetPath: 'backend/src/ccep/policy.ts',
    importTokens: ['ccep/policy'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'CCEP Signals (time-decayed & blended)',
    targetPath: 'backend/src/ccep/signals.ts',
    importTokens: ['ccep/signals'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'PagerDuty Connector',
    targetPath: 'backend/src/mcp/pagerduty.connector.ts',
    importTokens: ['pagerduty.connector'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'ChromaDB Client',
    targetPath: 'backend/src/chromadb/client.ts',
    importTokens: ['chromadb/client'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'Host Remediation Executor',
    targetPath: 'backend/src/agency/host-remediation.ts',
    importTokens: ['host-remediation'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'Remote Agent Events',
    targetPath: 'backend/src/agency/agent-events.ts',
    importTokens: ['agent-events'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'Remote Agent Router',
    targetPath: 'backend/src/routes/agent.routes.ts',
    importTokens: ['agent.routes'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'URL SSRF Guard',
    targetPath: 'backend/src/utils/url-guard.ts',
    importTokens: ['url-guard'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'RLS Tenant Helper (withOrgContext)',
    targetPath: 'backend/src/db/client.ts',
    importTokens: ['withOrgContext'],
    searchRoots: ['backend/src'],
  },
  {
    name: 'SandboxPreview (Approvals iframe protocol)',
    targetPath: 'frontend/components/ui/SandboxPreview.tsx',
    importTokens: ['SandboxPreview'],
    searchRoots: ['frontend/app', 'frontend/components'],
  },
];

// Dynamically add any explicit `backend/src/.../*.ts` or `frontend/.../*.tsx` path mentioned in README.md
const readmePathMatches = Array.from(
  new Set(readmeText.match(/(?:backend\/src|frontend\/(?:app|components|lib))\/[A-Za-z0-9_.\-\/]+\.(?:ts|tsx)/g) || [])
);

for (const relPath of readmePathMatches) {
  if (CORE_MODULE_CHECKS.some((c) => c.targetPath === relPath)) continue;
  // Skip entrypoints that sit at the top of the dependency tree
  if (relPath === 'backend/src/index.ts' || relPath === 'backend/src/app.ts') continue;
  const stem = path.basename(relPath).replace(/\.(ts|tsx)$/, '');
  CORE_MODULE_CHECKS.push({
    name: `README path (${relPath})`,
    targetPath: relPath,
    importTokens: [stem],
    searchRoots: [relPath.startsWith('frontend/') ? 'frontend' : 'backend/src'],
    readmeRequired: true,
  });
}

function main(): void {
  const failures: string[] = [];

  for (const mod of CORE_MODULE_CHECKS) {
    const absTarget = path.join(repoRoot, mod.targetPath);
    if (!fs.existsSync(absTarget)) {
      failures.push(`[MISSING FILE] ${mod.name}: ${mod.targetPath} does not exist`);
      continue;
    }

    const candidates = mod.searchRoots.flatMap((r) => walkFiles(path.join(repoRoot, r), ['.ts', '.tsx']));
    const importers: string[] = [];

    for (const file of candidates) {
      if (path.resolve(file) === path.resolve(absTarget)) continue;
      if (isTestFile(file)) continue;
      const content = fs.readFileSync(file, 'utf-8');
      const importLines = content
        .split('\n')
        .filter((line) => /^\s*import\b/.test(line) || /\brequire\s*\(/.test(line));
      const importText = importLines.join('\n');
      if (mod.importTokens.some((tok) => importText.includes(tok))) {
        importers.push(path.relative(repoRoot, file).replace(/\\/g, '/'));
      }
    }

    if (importers.length === 0) {
      failures.push(`[UNWIRED] ${mod.name} (${mod.targetPath}) has 0 non-test importers.`);
    } else {
      console.log(`  ✓ ${mod.name.padEnd(40)} <- ${importers.slice(0, 2).join(', ')}${importers.length > 2 ? ` (+${importers.length - 2})` : ''}`);
    }
  }

  // Explicitly ensure `withStepSpan` is invoked in non-test runtime code (D-01)
  const runnerPath = path.join(repoRoot, 'backend/src/orchestrator/runner.ts');
  const runnerSrc = fs.readFileSync(runnerPath, 'utf-8');
  if (!runnerSrc.includes('withStepSpan(')) {
    failures.push('[UNWIRED] withStepSpan is not invoked in backend/src/orchestrator/runner.ts');
  }

  if (failures.length > 0) {
    console.error('\n❌ check-wired FAILED:');
    for (const f of failures) console.error('  ' + f);
    process.exit(1);
  }

  console.log(`\n✅ All ${CORE_MODULE_CHECKS.length} README-listed & core modules are actively wired into non-test runtime paths.`);
}

main();

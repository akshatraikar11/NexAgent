import dotenv from 'dotenv';
import path from 'path';
import { DEFAULT_CCEP_THRESHOLD } from '../ccep/constants.js';

dotenv.config();

export const INSECURE_DEFAULT_JWT = 'nexagent_super_secret_jwt_key_2026_ccep_eval';

/**
 * Validates environment configuration according to fail-closed security rules.
 * Throws an Error with all collected failure messages if configuration is invalid.
 *
 * Rules:
 * 1. JWT_SECRET must be set and at least 32 characters long.
 * 2. JWT_SECRET must not match the known insecure default from the repository.
 * 3. When NODE_ENV === 'production', MOCK_MODE must not be 'true'.
 * 4. When MOCK_MODE !== 'true', GEMINI_API_KEY must be set and non-empty.
 * 5. When NODE_ENV === 'production', GITHUB_WEBHOOK_SECRET, SENTRY_WEBHOOK_SECRET,
 *    and JIRA_WEBHOOK_SECRET must all be set and non-empty.
 * 6. If EXECUTION_MODE is set, it must be 'shadow' or 'auto'.
 */
export function validateConfig(env: NodeJS.ProcessEnv = process.env): void {
  const errors: string[] = [];
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';
  const isMock = env.MOCK_MODE === 'true';

  // 1. JWT_SECRET checks (min 32 chars and not insecure default)
  const jwtSecret = env.JWT_SECRET || '';
  if (!jwtSecret) {
    errors.push('JWT_SECRET is required');
  } else if (jwtSecret.length < 32) {
    errors.push(`JWT_SECRET must be at least 32 characters (received ${jwtSecret.length})`);
  } else if (jwtSecret === INSECURE_DEFAULT_JWT) {
    errors.push('JWT_SECRET cannot be the publicly-known insecure default from the repository');
  }

  // 2. Production + Mock mode check
  if (isProd && isMock) {
    errors.push('Cannot run in production with MOCK_MODE=true');
  }

  // 3. Live mode requires GEMINI_API_KEY
  if (!isMock) {
    const geminiKey = env.GEMINI_API_KEY;
    if (!geminiKey || geminiKey.trim() === '' || geminiKey === 'mock_gemini_key') {
      errors.push('GEMINI_API_KEY is required when MOCK_MODE is not true');
    }
  }

  // 4. Production requires all three webhook secrets
  if (isProd) {
    if (!env.GITHUB_WEBHOOK_SECRET || env.GITHUB_WEBHOOK_SECRET.trim() === '') {
      errors.push('GITHUB_WEBHOOK_SECRET is required in production');
    }
    if (!env.SENTRY_WEBHOOK_SECRET || env.SENTRY_WEBHOOK_SECRET.trim() === '') {
      errors.push('SENTRY_WEBHOOK_SECRET is required in production');
    }
    if (!env.JIRA_WEBHOOK_SECRET || env.JIRA_WEBHOOK_SECRET.trim() === '') {
      errors.push('JIRA_WEBHOOK_SECRET is required in production');
    }
  }

  // 5. Production secrets must not be short/default/placeholder
  if (isProd) {
    const fitSecret = env.FIT_WEIGHTS_SECRET ?? '';
    if (!fitSecret || fitSecret.length < 16 || fitSecret === 'REPLACE_WITH_RANDOM_SECRET') {
      errors.push('FIT_WEIGHTS_SECRET is required in production (min 16 chars, not placeholder)');
    }
  }

  // 6. EXECUTION_MODE must be 'shadow' or 'auto' if provided
  const rawExecutionMode = (env.EXECUTION_MODE || '').trim().toLowerCase();
  if (rawExecutionMode !== '' && rawExecutionMode !== 'shadow' && rawExecutionMode !== 'auto') {
    errors.push(`EXECUTION_MODE must be 'shadow' or 'auto' (received '${env.EXECUTION_MODE}')`);
  }

  if (errors.length > 0) {
    const err = new Error(`[CONFIG] Invalid configuration:\n  - ${errors.join('\n  - ')}`);
    (err as any).errors = errors;
    throw err;
  }
}

export const config = {
  port: parseInt(process.env.PORT || '3001', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: process.env.JWT_SECRET || '',
  ccepThreshold: parseFloat(process.env.CCEP_THRESHOLD || String(DEFAULT_CCEP_THRESHOLD)),
  mockMode: process.env.MOCK_MODE === 'true',
  fitWeightsSecret: process.env.FIT_WEIGHTS_SECRET || '',
  mcpJiraCmd: process.env.MCP_JIRA_CMD || '',
  mcpSlackCmd: process.env.MCP_SLACK_CMD || '',
  mcpGithubCmd: process.env.MCP_GITHUB_CMD || '',
  mcpSentryCmd: process.env.MCP_SENTRY_CMD || '',
  chromaDbUrl: process.env.CHROMADB_URL || 'http://localhost:8000',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
  slackFallbackChannel: process.env.SLACK_FALLBACK_CHANNEL || '',
  sentryAuthToken: process.env.SENTRY_AUTH_TOKEN || '',
  sentryBaseUrl: process.env.SENTRY_BASE_URL || 'https://sentry.io',
  remediationExecutor: (process.env.REMEDIATION_EXECUTOR || '').trim().toLowerCase(),
  agentTaskTimeoutMs: Math.max(500, parseInt(process.env.AGENT_TASK_TIMEOUT_MS || '15000', 10) || 15000),
  langfuse: {
    publicKey: process.env.LANGFUSE_PUBLIC_KEY || '',
    secretKey: process.env.LANGFUSE_SECRET_KEY || '',
    baseUrl: process.env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com',
  },
  bootstrapWeightsPath: path.resolve(process.cwd(), 'weights.json'),
};

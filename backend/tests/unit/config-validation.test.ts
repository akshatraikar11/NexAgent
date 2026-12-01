import { describe, it, expect } from 'vitest';
import { validateConfig, INSECURE_DEFAULT_JWT } from '../../src/config/index.js';

describe('Config Validation — Fail-Closed Rules', () => {
  const validSecret32 = 'this_is_a_valid_32_char_secret!!';

  it('passes on valid development mock config', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: validSecret32,
      });
    }).not.toThrow();
  });

  it('rejects missing or empty JWT_SECRET', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: '',
      });
    }).toThrow(/JWT_SECRET is required/);
  });

  it('rejects short JWT_SECRET (< 32 chars)', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: 'short_secret_only_23_chars',
      });
    }).toThrow(/JWT_SECRET must be at least 32 characters/);
  });

  it('rejects the publicly-known insecure default JWT secret', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: INSECURE_DEFAULT_JWT,
      });
    }).toThrow(/insecure default/);
  });

  it('refuses to start when NODE_ENV is production and MOCK_MODE is true', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'production',
        MOCK_MODE: 'true',
        JWT_SECRET: validSecret32,
      });
    }).toThrow(/Cannot run in production with MOCK_MODE=true/);
  });

  it('requires GEMINI_API_KEY when MOCK_MODE is not true', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'false',
        JWT_SECRET: validSecret32,
        GEMINI_API_KEY: '',
      });
    }).toThrow(/GEMINI_API_KEY is required when MOCK_MODE is not true/);

    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'false',
        JWT_SECRET: validSecret32,
        GEMINI_API_KEY: 'mock_gemini_key',
      });
    }).toThrow(/GEMINI_API_KEY is required when MOCK_MODE is not true/);
  });

  it('passes live mode when GEMINI_API_KEY is provided and MOCK_MODE is false', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'false',
        JWT_SECRET: validSecret32,
        GEMINI_API_KEY: 'valid_api_key_for_testing',
      });
    }).not.toThrow();
  });

  it('requires all three webhook secrets when NODE_ENV is production', () => {
    const baseProdEnv = {
      NODE_ENV: 'production',
      MOCK_MODE: 'false',
      JWT_SECRET: validSecret32,
      GEMINI_API_KEY: 'valid_api_key_for_testing',
    };

    expect(() => {
      validateConfig({
        ...baseProdEnv,
      });
    }).toThrow(/GITHUB_WEBHOOK_SECRET is required in production/);

    expect(() => {
      validateConfig({
        ...baseProdEnv,
        GITHUB_WEBHOOK_SECRET: 'gh_secret',
      });
    }).toThrow(/SENTRY_WEBHOOK_SECRET is required in production/);

    expect(() => {
      validateConfig({
        ...baseProdEnv,
        GITHUB_WEBHOOK_SECRET: 'gh_secret',
        SENTRY_WEBHOOK_SECRET: 'sentry_secret',
      });
    }).toThrow(/JIRA_WEBHOOK_SECRET is required in production/);
  });

  it('passes production validation when all credentials and webhook secrets are present', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'production',
        MOCK_MODE: 'false',
        JWT_SECRET: validSecret32,
        GEMINI_API_KEY: 'valid_api_key_for_testing',
        GITHUB_WEBHOOK_SECRET: 'gh_secret_prod_value',
        SENTRY_WEBHOOK_SECRET: 'sentry_secret_prod_value',
        JIRA_WEBHOOK_SECRET: 'jira_secret_prod_value',
        FIT_WEIGHTS_SECRET: 'a_strong_fit_weights_secret_32ch',
      });
    }).not.toThrow();
  });

  it('rejects unimplemented or invalid EXECUTION_MODE values (including assist)', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: validSecret32,
        EXECUTION_MODE: 'assist',
      });
    }).toThrow(/EXECUTION_MODE must be 'shadow' or 'auto'/);

    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: validSecret32,
        EXECUTION_MODE: 'invalid_mode',
      });
    }).toThrow(/EXECUTION_MODE must be 'shadow' or 'auto'/);
  });

  it('rejects placeholder FIT_WEIGHTS_SECRET in production', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'production',
        MOCK_MODE: 'false',
        JWT_SECRET: validSecret32,
        GEMINI_API_KEY: 'valid_api_key_for_testing',
        GITHUB_WEBHOOK_SECRET: 'gh_secret_prod_value',
        SENTRY_WEBHOOK_SECRET: 'sentry_secret_prod_value',
        JIRA_WEBHOOK_SECRET: 'jira_secret_prod_value',
        FIT_WEIGHTS_SECRET: 'REPLACE_WITH_RANDOM_SECRET',
      });
    }).toThrow(/FIT_WEIGHTS_SECRET is required in production/);
  });

  it('accepts shadow and auto EXECUTION_MODE values', () => {
    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: validSecret32,
        EXECUTION_MODE: 'shadow',
      });
    }).not.toThrow();

    expect(() => {
      validateConfig({
        NODE_ENV: 'development',
        MOCK_MODE: 'true',
        JWT_SECRET: validSecret32,
        EXECUTION_MODE: 'auto',
      });
    }).not.toThrow();
  });
});


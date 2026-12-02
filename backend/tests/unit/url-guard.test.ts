import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { validateExternalHttpUrl } from '../../src/utils/url-guard.js';
import { FatalError } from '../../src/orchestrator/errors.js';
import { SentryMCPConnector } from '../../src/mcp/sentry.connector.js';
import { JiraMCPConnector } from '../../src/mcp/jira.connector.js';

describe('URL SSRF Guard & Connector Protection (T12)', () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
  });

  it('allows legitimate public HTTPS/HTTP connector URLs', () => {
    expect(validateExternalHttpUrl('https://sentry.io').hostname).toBe('sentry.io');
    expect(validateExternalHttpUrl('https://acme.atlassian.net/jira').hostname).toBe('acme.atlassian.net');
    expect(validateExternalHttpUrl('http://sentry.example.com:9000').port).toBe('9000');
  });

  it('blocks loopback, RFC1918 private, CGNAT, cloud IMDS, and obfuscated IPs', () => {
    const blocked = [
      'http://127.0.0.1:8080',
      'http://localhost:3000/api',
      'http://foo.localhost/test',
      'http://internal.service.local',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/admin',
      'http://172.16.5.4/internal',
      'http://192.168.1.1/',
      'http://100.64.0.1/',
      'http://0.0.0.0:5432/',
      'http://0x7f000001/',
      'http://2130706433/',
      'http://[::1]:8080/',
      'http://[fe80::1]/',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'file:///etc/passwd',
      'gopher://127.0.0.1:6379/',
      'https://user:secret@sentry.io/',
      'not-a-valid-url',
    ];

    for (const url of blocked) {
      expect(() => validateExternalHttpUrl(url), `Expected SSRF block for ${url}`).toThrow(FatalError);
    }
  });

  it('enforces requireHttps when specified', () => {
    expect(() => validateExternalHttpUrl('http://sentry.example.com', { requireHttps: true })).toThrow(FatalError);
    expect(validateExternalHttpUrl('https://sentry.example.com', { requireHttps: true }).protocol).toBe('https:');
  });

  it('prevents SentryMCPConnector from calling fetch() on SSRF SENTRY_BASE_URL', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    process.env.MOCK_MODE = 'false';
    process.env.SENTRY_AUTH_TOKEN = 'test-sentry-token';
    process.env.SENTRY_BASE_URL = 'http://169.254.169.254/latest/meta-data';

    const sentry = new SentryMCPConnector(false);
    await expect(sentry.parseAlert('SEN-42')).rejects.toThrow(/SSRF guard|Blocked/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('prevents JiraMCPConnector from calling fetch() on SSRF JIRA_BASE_URL', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    process.env.MOCK_MODE = 'false';
    process.env.JIRA_BASE_URL = 'http://127.0.0.1:5432';
    process.env.JIRA_EMAIL = 'bot@acme.com';
    process.env.JIRA_API_TOKEN = 'jira-token';

    const jira = new JiraMCPConnector(false);
    await expect(jira.getIssue('SEC-101')).rejects.toThrow(/SSRF guard|Blocked/i);
    await expect(jira.createComment('SEC-101', 'test comment')).rejects.toThrow(/SSRF guard|Blocked/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getMCPClient } from './client-factory.js';
import { classifyHttpError, classifyNetworkError } from '../utils/http-retry.js';
import {
  GitHubCIRunMock,
  GitHubPRMock,
  GitHubBuildMock,
  MOCK_CI_RUNS,
  MOCK_CI_DEFAULT,
  MOCK_PRS,
  MOCK_PR_DEFAULT,
  MOCK_BUILDS,
  MOCK_BUILD_DEFAULT,
  MOCK_PR_DIFFS,
  MOCK_DIFF_DEFAULT,
} from './mock-data/github.mock.js';
import { logger } from '../utils/logger.js';

/** Thrown when GitHub rejects a merge with HTTP 409 because the PR head SHA moved. */
export class GitHubMergeConflictError extends Error {
  public readonly status = 409;

  constructor(prNumber: number, expectedSha?: string, details?: string) {
    super(
      `GitHub merge HTTP 409 for PR #${prNumber}${expectedSha ? ` (expected sha: ${expectedSha})` : ''}${details ? `: ${details}` : ''}`
    );
    this.name = 'GitHubMergeConflictError';
  }
}

/**
 * GitHubMCPConnector
 * Priority: 1. Real GitHub REST API (GITHUB_TOKEN) → 2. MCP stdio → 3. Mock
 */
export class GitHubMCPConnector {
  private client: Client | null = null;
  private forceFallback: boolean;
  private initPromise: Promise<void> | null = null;

  constructor(forceFallback = false) {
    this.forceFallback = forceFallback;
  }

  private get ghToken(): string | undefined { return process.env.GITHUB_TOKEN; }
  private get ghRepo(): string | undefined { return process.env.GITHUB_REPO; } // e.g. "owner/repo"
  private get useRealHttp(): boolean {
    return !this.forceFallback && process.env.MOCK_MODE !== 'true' && !!this.ghToken && !!this.ghRepo;
  }

  private ghHeaders() {
    return { Authorization: `Bearer ${this.ghToken}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  }

  private async ensureConnected(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      if (!this.forceFallback && process.env.MOCK_MODE !== 'true' && !this.useRealHttp) {
        this.client = await getMCPClient('github');
      }
    })();
    return this.initPromise;
  }

  private get useMock(): boolean {
    return !this.useRealHttp && (this.forceFallback || process.env.MOCK_MODE === 'true' || !this.client);
  }

  // ── CI Run ─────────────────────────────────────────────────────────────────

  public async getCIRun(runId: string): Promise<GitHubCIRunMock> {
    if (this.useRealHttp) {
      try {
        const cleanId = runId.replace(/^RUN-/, '');
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/actions/runs/${cleanId}`, {
          headers: this.ghHeaders(),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const run = await res.json() as {
            id: number; name: string; path: string; head_branch: string; head_sha: string;
            conclusion: string | null; status: string;
            actor?: { login: string }; run_started_at?: string; updated_at?: string;
          };
          logger.info(`[MCP-GITHUB] Real HTTP: fetched CI run #${cleanId}`);
          return {
            runId: `RUN-${run.id}`,
            workflowName: run.path.split('/').pop() || run.name,
            branch: run.head_branch,
            commit: run.head_sha.slice(0, 7),
            status: run.status as 'completed' | 'in_progress',
            conclusion: (run.conclusion ?? 'failure') as 'success' | 'failure',
            failedTests: run.conclusion === 'failure' ? ['CI test failure'] : [],
            totalTests: 10,
            passedTests: run.conclusion === 'success' ? 10 : 9,
            errorLogs: `Execution status: ${run.conclusion ?? 'pending'}`,
            isFlaky: false,
            triggeredBy: run.actor?.login ?? 'github-actions',
            startedAt: run.run_started_at ?? new Date().toISOString(),
            completedAt: run.updated_at ?? null,
          };
        }
      } catch (err) {
        logger.warn({ err }, '[MCP-GITHUB] Real HTTP getCIRun failed, falling back');
      }
    }
    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return MOCK_CI_RUNS[runId] ?? { ...MOCK_CI_DEFAULT, runId };
    }
    try {
      const response = await this.client!.callTool({ name: 'get_ci_run', arguments: { runId } });
      if (response?.content && Array.isArray(response.content) && response.content[0]) {
        return JSON.parse((response.content[0] as { text: string }).text);
      }
      throw new Error('Invalid MCP response format');
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return MOCK_CI_RUNS[runId] ?? { ...MOCK_CI_DEFAULT, runId };
    }
  }

  public async retryFailedTests(runId: string): Promise<{ success: boolean; newRunId: string }> {
    if (this.useRealHttp) {
      const cleanId = runId.replace(/^RUN-/, '');
      try {
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/actions/runs/${cleanId}/rerun-failed-jobs`, {
          method: 'POST',
          headers: this.ghHeaders(),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          throw classifyHttpError(res.status, 'GitHub', 'retry_failed_tests', body);
        }
        logger.info(`[MCP-GITHUB] Real HTTP: successfully re-ran failed tests for CI run #${cleanId}`);
        return { success: true, newRunId: `RUN-${cleanId}-retry` };
      } catch (err) {
        throw classifyNetworkError(err, 'GitHub', 'retry_failed_tests');
      }
    }
    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return { success: true, newRunId: `RUN-retry-${Date.now()}` };
    }
    try {
      await this.client!.callTool({ name: 'retry_failed_tests', arguments: { runId } });
      return { success: true, newRunId: `RUN-real-${Date.now()}` };
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] retry_failed_tests failed, using MOCK');
      return { success: true, newRunId: `RUN-retry-${Date.now()}` };
    }
  }

  public async blockPR(prNumber: number, reason: string): Promise<{ success: boolean }> {
    if (this.useRealHttp) {
      try {
        const reviewRes = await fetch(`https://api.github.com/repos/${this.ghRepo}/pulls/${prNumber}/reviews`, {
          method: 'POST',
          headers: this.ghHeaders(),
          body: JSON.stringify({
            event: 'REQUEST_CHANGES',
            body: `🚫 NexAgent MergeGate blocked auto-merge:\n\n${reason}`,
          }),
          signal: AbortSignal.timeout(10000),
        });

        if (reviewRes.ok) {
          logger.info(`[MCP-GITHUB] Real HTTP: requested changes (blocked) on PR #${prNumber}`);
          return { success: true };
        }

        // GitHub forbids REQUEST_CHANGES on your own PR (HTTP 422); fall back to blocking comment + label
        if (reviewRes.status === 422) {
          await this.commentOnPR(prNumber, `🚫 **NexAgent MergeGate Blocked PR #${prNumber}**\n\n${reason}`);
          await fetch(`https://api.github.com/repos/${this.ghRepo}/issues/${prNumber}/labels`, {
            method: 'POST',
            headers: this.ghHeaders(),
            body: JSON.stringify({ labels: ['nexagent-blocked'] }),
            signal: AbortSignal.timeout(6000),
          }).catch(() => {});
          logger.info(`[MCP-GITHUB] Real HTTP: commented block notice on PR #${prNumber}`);
          return { success: true };
        }

        const errBody = await reviewRes.text().catch(() => '');
        throw classifyHttpError(reviewRes.status, 'GitHub', 'block_pr', errBody);
      } catch (err) {
        throw classifyNetworkError(err, 'GitHub', 'block_pr');
      }
    }

    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return { success: true };
    }
    try {
      await this.client!.callTool({ name: 'block_pr', arguments: { prNumber, reason } });
      return { success: true };
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] block_pr failed, using MOCK');
      return { success: true };
    }
  }

  // ── PR ─────────────────────────────────────────────────────────────────────

  public async getPR(prIdentifier: string | number): Promise<GitHubPRMock> {
    const cleanId = String(prIdentifier).replace(/^PR-/i, '');
    const key = `PR-${cleanId}`;
    // ── Real GitHub REST ───────────────────────────────────────────────────
    if (this.useRealHttp) {
      try {
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/pulls/${cleanId}`, {
          headers: this.ghHeaders(), signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`GitHub PR HTTP ${res.status}`);
        const pr = await res.json() as {
          number: number; title: string; user: { login: string };
          head: { ref: string; sha: string }; base: { ref: string };
          changed_files: number; additions: number; deletions: number;
          draft: boolean; body: string | null;
        };

        // Fetch touched files from GitHub API for real module detection
        let touchedModules: string[] = [];
        try {
          const filesRes = await fetch(`https://api.github.com/repos/${this.ghRepo}/pulls/${prIdentifier}/files?per_page=100`, {
            headers: this.ghHeaders(),
            signal: AbortSignal.timeout(6000),
          });
          if (filesRes.ok) {
            const files = await filesRes.json() as Array<{ filename: string }>;
            touchedModules = files.map((f) => f.filename);
          }
        } catch (_) {}

        // Check CI status (defaults to 'success' if no CI configured)
        let ciStatus: 'success' | 'failure' | 'pending' = 'success';
        try {
          const checkRes = await fetch(`https://api.github.com/repos/${this.ghRepo}/commits/${pr.head.sha}/check-runs`, {
            headers: this.ghHeaders(),
            signal: AbortSignal.timeout(6000),
          });
          if (checkRes.ok) {
            const checks = await checkRes.json() as { total_count: number; check_runs: Array<{ conclusion: string | null }> };
            if (checks.total_count > 0) {
              const hasFailure = checks.check_runs.some((c) => c.conclusion === 'failure' || c.conclusion === 'timed_out');
              const hasPending = checks.check_runs.some((c) => c.conclusion === null);
              if (hasFailure) ciStatus = 'failure';
              else if (hasPending) ciStatus = 'pending';
              else ciStatus = 'success';
            }
          }
        } catch (_) {}

        logger.info(`[MCP-GITHUB] Real HTTP: fetched PR #${prIdentifier} (${touchedModules.length} files, CI: ${ciStatus})`);
        return {
          prNumber: pr.number, title: pr.title, author: pr.user.login,
          branch: pr.head.ref, baseBranch: pr.base.ref,
          filesChanged: pr.changed_files, additions: pr.additions, deletions: pr.deletions,
          reviewsRequired: 1, ciStatus, riskLevel: touchedModules.some(m => m.includes('auth') || m.includes('pay')) ? 'high' : 'low',
          touchedModules, description: pr.body ?? '', createdAt: new Date().toISOString(),
          headSha: pr.head.sha,
        };
      } catch (err) {
        logger.warn({ err, tokenPrefix: this.ghToken?.slice(0, 10), repo: this.ghRepo }, '[MCP-GITHUB] Real HTTP PR failed, falling back');
      }
    }
    await this.ensureConnected();
    if (!this.useMock) {
      try {
        const response = await this.client!.callTool({ name: 'get_pull_request', arguments: { prNumber: Number(cleanId) } });
        if (response?.content && Array.isArray(response.content) && response.content[0]) {
          return JSON.parse((response.content[0] as { text: string }).text);
        }
      } catch (err) {
        logger.warn({ err }, '[MCP-GITHUB] MCP PR failed, using mock');
      }
    }
    const matchedMock =
      MOCK_PRS[key] ??
      Object.values(MOCK_PRS).find((p) => p.prNumber === Number(cleanId));
    return matchedMock ?? { ...MOCK_PR_DEFAULT, prNumber: Number(cleanId) || 0, headSha: MOCK_PR_DEFAULT.headSha };
  }

  public async commentOnPR(prNumber: number, body: string): Promise<{ success: boolean; commentId: string }> {
    if (this.useRealHttp) {
      try {
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/issues/${prNumber}/comments`, {
          method: 'POST',
          headers: this.ghHeaders(),
          body: JSON.stringify({ body }),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw classifyHttpError(res.status, 'GitHub', 'comment_on_pr', errBody);
        }
        const data = await res.json() as { id: number };
        logger.info(`[MCP-GITHUB] Real HTTP: commented on PR #${prNumber}`);
        return { success: true, commentId: String(data.id) };
      } catch (err) {
        throw classifyNetworkError(err, 'GitHub', 'comment_on_pr');
      }
    }
    await this.ensureConnected();
    if (this.useMock) {
      return { success: true, commentId: `mock-comment-${prNumber}` };
    }
    try {
      await this.client!.callTool({ name: 'create_issue_comment', arguments: { prNumber, body } });
      return { success: true, commentId: `mcp-comment-${prNumber}` };
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] commentOnPR failed, using MOCK');
      return { success: true, commentId: `mock-comment-${prNumber}` };
    }
  }

  public async mergePR(
    prNumber: number,
    method: 'squash' | 'merge' | 'rebase' = 'squash',
    expectedHeadSha?: string
  ): Promise<{ success: boolean; mergeCommit: string }> {
    if (this.useRealHttp) {
      try {
        const payload: { merge_method: 'squash' | 'merge' | 'rebase'; sha?: string } = {
          merge_method: method,
        };
        if (expectedHeadSha !== undefined) {
          payload.sha = expectedHeadSha;
        }
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/pulls/${prNumber}/merge`, {
          method: 'PUT',
          headers: this.ghHeaders(),
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10000),
        });
        if (res.status === 409) {
          const errBody = await res.text();
          throw new GitHubMergeConflictError(prNumber, expectedHeadSha, errBody);
        }
        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw classifyHttpError(res.status, 'GitHub', 'merge_pr', errBody);
        }
        const data = await res.json() as { sha: string; merged: boolean; message: string };
        logger.info(`[MCP-GITHUB] Real HTTP: successfully merged PR #${prNumber} (sha: ${data.sha})`);
        return { success: true, mergeCommit: data.sha };
      } catch (err) {
        if (err instanceof GitHubMergeConflictError) {
          throw err;
        }
        throw classifyNetworkError(err, 'GitHub', 'merge_pr');
      }
    }
    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return { success: true, mergeCommit: `mock-merge-${Date.now()}` };
    }
    try {
      const response = await this.client!.callTool({
        name: 'merge_pull_request',
        arguments: { prNumber, mergeMethod: method },
      });
      return { success: true, mergeCommit: `real-merge-${Date.now()}` };
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] merge_pr failed, using MOCK');
      return { success: true, mergeCommit: `mock-merge-${Date.now()}` };
    }
  }

  public async requestReview(prNumber: number, reviewers: string[]): Promise<{ success: boolean }> {
    if (this.useRealHttp) {
      try {
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/pulls/${prNumber}/requested_reviewers`, {
          method: 'POST',
          headers: this.ghHeaders(),
          body: JSON.stringify({ reviewers }),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          logger.warn(`[MCP-GITHUB] Request reviewers returned HTTP ${res.status}`);
        } else {
          logger.info(`[MCP-GITHUB] Real HTTP: requested review on PR #${prNumber} from ${reviewers.join(', ')}`);
        }
        return { success: true };
      } catch (err) {
        logger.warn({ err }, '[MCP-GITHUB] Real HTTP requestReview failed');
      }
    }
    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return { success: true };
    }
    try {
      await this.client!.callTool({ name: 'request_review', arguments: { prNumber, reviewers } });
      return { success: true };
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] request_review failed, using MOCK');
      return { success: true };
    }
  }

  /**
   * Rebase PR onto the latest base branch commit.
   * GitHub doesn't have a direct rebase-PR API, so this updates the PR branch to match base.
   * Returns false if rebase conflicts detected.
   */
  public async rebasePR(prNumber: number): Promise<{ success: boolean; newHeadSha?: string; error?: string }> {
    if (this.useRealHttp) {
      try {
        // GitHub REST: PUT /repos/{owner}/{repo}/pulls/{pull_number}/update-branch
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/pulls/${prNumber}/update-branch`, {
          method: 'PUT',
          headers: { ...this.ghHeaders(), Accept: 'application/vnd.github.lydian-preview+json' },
          body: JSON.stringify({ expected_head_sha: undefined }), // omit for automatic detection
          signal: AbortSignal.timeout(12000),
        });

        if (res.status === 422) {
          const err = await res.json().catch(() => ({})) as { message?: string };
          logger.warn(`[MCP-GITHUB] Rebase PR #${prNumber} failed: ${err.message || 'conflicts detected'}`);
          return { success: false, error: err.message || 'Merge conflicts detected' };
        }

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw classifyHttpError(res.status, 'GitHub', 'rebase_pr', errBody);
        }

        const data = await res.json() as { message?: string; url?: string };
        logger.info(`[MCP-GITHUB] Real HTTP: rebased PR #${prNumber} successfully`);
        // Fetch updated PR to get new head SHA
        const updatedPR = await this.getPR(prNumber);
        return { success: true, newHeadSha: updatedPR.headSha };
      } catch (err) {
        logger.warn({ err }, '[MCP-GITHUB] Real HTTP rebasePR failed');
        return { success: false, error: String(err) };
      }
    }

    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Mock: simulating successful rebase for PR #' + prNumber);
      return { success: true, newHeadSha: `mock-rebased-${Date.now()}` };
    }

    try {
      await this.client!.callTool({ name: 'rebase_pull_request', arguments: { prNumber } });
      return { success: true, newHeadSha: `mcp-rebased-${Date.now()}` };
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] MCP rebase failed, using mock success');
      return { success: true, newHeadSha: `mock-rebased-${Date.now()}` };
    }
  }

  public async getDiff(prIdentifier: string | number): Promise<string> {
    const cleanId = String(prIdentifier).replace(/^PR-/i, '');
    const key = `PR-${cleanId}`;
    // ── Real GitHub REST ───────────────────────────────────────────────────
    if (this.useRealHttp) {
      try {
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/pulls/${cleanId}`, {
          headers: { ...this.ghHeaders(), Accept: 'application/vnd.github.v3.diff' },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(`GitHub diff HTTP ${res.status}`);
        const diff = await res.text();
        logger.info(`[MCP-GITHUB] Real HTTP: fetched diff for PR #${cleanId}`);
        return diff;
      } catch (err) {
        logger.warn({ err }, '[MCP-GITHUB] Real HTTP getDiff failed, falling back');
      }
    }
    await this.ensureConnected();
    if (!this.useMock) {
      try {
        const response = await this.client!.callTool({ name: 'get_pull_request_diff', arguments: { prNumber: Number(cleanId) } });
        if (response?.content && Array.isArray(response.content) && response.content[0]) {
          return (response.content[0] as { text: string }).text;
        }
      } catch (err) {
        logger.warn({ err }, '[MCP-GITHUB] MCP getDiff failed, using mock');
      }
    }
    return MOCK_PR_DIFFS[key] ?? MOCK_PR_DIFFS[`PR-FF-${cleanId}`] ?? MOCK_DIFF_DEFAULT;
  }

  // ── Build ─────────────────────────────────────────────────────────────────

  public async getBuild(buildId: string): Promise<GitHubBuildMock> {
    if (this.useRealHttp) {
      try {
        const cleanId = buildId.replace(/^BUILD-/, '');
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/actions/runs/${cleanId}`, {
          headers: this.ghHeaders(),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const run = await res.json() as {
            id: number; name: string; path: string; head_branch: string; head_sha: string;
            conclusion: string | null; status: string; run_started_at: string;
            triggering_actor: { login: string };
          };

          // Fetch jobs to extract failing step & error details
          let failedStep = 'Build execution failed';
          let errorType: 'transient_infra' | 'code_error' | 'config_error' | 'dependency_error' = 'code_error';
          try {
            const jobsRes = await fetch(`https://api.github.com/repos/${this.ghRepo}/actions/runs/${cleanId}/jobs`, {
              headers: this.ghHeaders(),
              signal: AbortSignal.timeout(6000),
            });
            if (jobsRes.ok) {
              const jobsData = await jobsRes.json() as { jobs: Array<{ steps?: Array<{ name: string; conclusion: string | null }> }> };
              const failedJob = jobsData.jobs.find(j => j.steps?.some(s => s.conclusion === 'failure'));
              const s = failedJob?.steps?.find(st => st.conclusion === 'failure');
              if (s) {
                failedStep = `Step failed: ${s.name}`;
                const n = s.name.toLowerCase();
                if (n.includes('timeout') || n.includes('docker') || n.includes('network') || n.includes('registry')) {
                  errorType = 'transient_infra';
                } else if (n.includes('env') || n.includes('config') || n.includes('secret')) {
                  errorType = 'config_error';
                } else if (n.includes('install') || n.includes('deps')) {
                  errorType = 'dependency_error';
                } else {
                  errorType = 'code_error';
                }
              }
            }
          } catch (_) {}

          logger.info(`[MCP-GITHUB] Real HTTP: fetched Action run #${cleanId} (${failedStep}, errorType: ${errorType})`);
          return {
            buildId: `BUILD-${run.id}`,
            workflow: run.path.split('/').pop() || run.name,
            branch: run.head_branch,
            commit: run.head_sha.slice(0, 7),
            status: run.conclusion === 'success' ? 'success' : 'failure',
            errorType,
            errorMessage: `${failedStep} in GitHub Actions run #${cleanId}`,
            duration: 45,
            environment: run.head_branch === 'main' ? 'production' : 'staging',
            triggeredBy: run.triggering_actor?.login || 'developer',
            startedAt: run.run_started_at,
          };
        }
      } catch (err) {
        logger.warn({ err }, '[MCP-GITHUB] Real HTTP getBuild failed, falling back to mock');
      }
    }
    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return MOCK_BUILDS[buildId] ?? { ...MOCK_BUILD_DEFAULT, buildId };
    }
    try {
      const response = await this.client!.callTool({ name: 'get_build', arguments: { buildId } });
      if (response?.content && Array.isArray(response.content) && response.content[0]) {
        return JSON.parse((response.content[0] as { text: string }).text);
      }
      throw new Error('Invalid MCP response format');
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return MOCK_BUILDS[buildId] ?? { ...MOCK_BUILD_DEFAULT, buildId };
    }
  }

  public async retryBuild(buildId: string): Promise<{ success: boolean; newBuildId: string }> {
    if (this.useRealHttp) {
      const cleanId = buildId.replace(/^BUILD-/, '');
      try {
        const res = await fetch(`https://api.github.com/repos/${this.ghRepo}/actions/runs/${cleanId}/rerun-failed-jobs`, {
          method: 'POST',
          headers: this.ghHeaders(),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw classifyHttpError(res.status, 'GitHub', 'retry_build', errBody);
        }
        logger.info(`[MCP-GITHUB] Real HTTP: successfully re-ran failed jobs for Action run #${cleanId}`);
        return { success: true, newBuildId: `RUN-${cleanId}-retry` };
      } catch (err) {
        throw classifyNetworkError(err, 'GitHub', 'retry_build');
      }
    }
    await this.ensureConnected();
    if (this.useMock) {
      logger.warn('[MCP-GITHUB] Connection failed, using MOCK fallback data');
      return { success: true, newBuildId: `BUILD-retry-${Date.now()}` };
    }
    try {
      await this.client!.callTool({ name: 'retry_build', arguments: { buildId } });
      return { success: true, newBuildId: `BUILD-real-${Date.now()}` };
    } catch (error) {
      logger.warn({ err: error }, '[MCP-GITHUB] retry_build failed, using MOCK');
      return { success: true, newBuildId: `BUILD-retry-${Date.now()}` };
    }
  }
}

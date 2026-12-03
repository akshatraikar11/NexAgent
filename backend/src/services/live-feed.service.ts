import fs from 'node:fs';
import path from 'node:path';
import { validateExternalHttpUrl } from '../utils/url-guard.js';
import { logger } from '../utils/logger.js';

export type LiveFeedPipelineType =
  | 'TICKET_TRIAGE'
  | 'INCIDENT_RESPONSE'
  | 'CI_TRIAGE'
  | 'BUILD_DEPLOY'
  | 'MERGEGATE';

export interface LiveFeedResponse<T = Record<string, unknown>> {
  pipelineType: LiveFeedPipelineType;
  source: 'live_api' | 'cached_dataset';
  provider: string;
  fetchedAt: string;
  repo?: string;
  items: T[];
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEFAULT_PUBLIC_REPO = 'expressjs/express';
const CACHE_TTL_MS = 60_000;
const USER_AGENT = 'NexAgent-LiveOps/1.1';

const feedCache = new Map<string, { expiresAt: number; payload: LiveFeedResponse }>();

export function parsePublicRepo(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_PUBLIC_REPO;
  if (!REPO_PATTERN.test(trimmed) || trimmed.includes('..')) {
    throw new Error('Invalid GitHub repository format. Expected owner/repo.');
  }
  return trimmed;
}

async function fetchJsonSafe<T>(url: string, headers: Record<string, string> = {}, timeoutMs = 6000): Promise<T> {
  const safe = validateExternalHttpUrl(url, { requireHttps: true });
  const res = await fetch(safe.toString(), {
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${safe.hostname}`);
  }
  return (await res.json()) as T;
}

async function fetchTextSafe(url: string, headers: Record<string, string> = {}, timeoutMs = 6000): Promise<string> {
  const safe = validateExternalHttpUrl(url, { requireHttps: true });
  const res = await fetch(safe.toString(), {
    headers: {
      'User-Agent': USER_AGENT,
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${safe.hostname}`);
  }
  return res.text();
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

function readExternalJson<T>(fileName: string): T | null {
  try {
    const filePath = path.resolve(__dirname, '..', '..', 'data', 'external', fileName);
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function readRealCsvTickets(limit = 5): Array<Record<string, unknown>> {
  try {
    const filePath = path.resolve(__dirname, '..', '..', 'data', 'real_scenarios.csv');
    if (!fs.existsSync(filePath)) return [];
    const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/).slice(1);
    const results: Array<Record<string, unknown>> = [];
    for (const line of lines) {
      if (!line.trim() || line.includes('"')) continue;
      const parts = line.split(',');
      if (parts.length < 8) continue;
      const [id, text, cat, priority] = parts;
      const cleanCat =
        /security/i.test(cat) ? 'SECURITY' :
        /bill|finance/i.test(cat) ? 'BILLING' :
        /infra|network|email/i.test(cat) ? 'INFRASTRUCTURE' : 'IT_SUPPORT';
      results.push({
        key: id.toUpperCase(),
        title: text.slice(0, 72),
        description: text,
        category: cleanCat,
        priority: priority.toUpperCase(),
        reporter: 'it-ticket-triage-dataset',
        sourceLabel: 'Real IT Helpdesk Dataset',
        created: new Date().toISOString(),
      });
      if (results.length >= limit) break;
    }
    return results;
  } catch {
    return [];
  }
}

function mapBugzillaCategory(component: string, summary: string): string {
  const txt = `${component} ${summary}`.toLowerCase();
  if (/sec|auth|password|token|cve|ssl|cert|perm/.test(txt)) return 'SECURITY';
  if (/net|proxy|dns|server|db|timeout|crash|build/.test(txt)) return 'INFRASTRUCTURE';
  if (/bill|pay|invoice|charge/.test(txt)) return 'BILLING';
  return 'IT_SUPPORT';
}

function mapBugzillaPriority(priority?: string): string {
  const p = (priority || '').toUpperCase();
  if (p === 'P1') return 'CRITICAL';
  if (p === 'P2') return 'HIGH';
  if (p === 'P3') return 'MEDIUM';
  return 'LOW';
}

async function fetchLiveTickets(): Promise<LiveFeedResponse> {
  const realCsv = readRealCsvTickets(4);
  try {
    const data = await fetchJsonSafe<{
      bugs?: Array<{
        id: number;
        summary: string;
        component?: string;
        priority?: string;
        status?: string;
        creation_time?: string;
      }>;
    }>(
      'https://bugzilla.mozilla.org/rest/bug?limit=6&bug_status=NEW&include_fields=id,summary,status,priority,component,creation_time'
    );
    const liveBugs = (data.bugs ?? []).map((b) => ({
      key: `BZ-${b.id}`,
      title: b.summary,
      description: `[Mozilla Bugzilla · Component: ${b.component ?? 'Core'} · Status: ${b.status ?? 'NEW'}] ${b.summary}`,
      category: mapBugzillaCategory(b.component ?? '', b.summary),
      priority: mapBugzillaPriority(b.priority),
      reporter: 'bugzilla.mozilla.org',
      sourceLabel: 'Mozilla Bugzilla Live API',
      created: b.creation_time ?? new Date().toISOString(),
    }));
    if (liveBugs.length > 0) {
      return {
        pipelineType: 'TICKET_TRIAGE',
        source: 'live_api',
        provider: 'Mozilla Bugzilla REST API + Real Helpdesk Dataset',
        fetchedAt: new Date().toISOString(),
        items: [...liveBugs, ...realCsv],
      };
    }
  } catch (err) {
    logger.warn({ err }, '[LIVE-FEED] Bugzilla live fetch failed, falling back to cached dataset');
  }

  const cachedBugs = readExternalJson<Array<{ id: number; summary: string; component?: string; priority?: string; status?: string }>>(
    'bugzilla_tickets_sample.json'
  ) ?? [];

  return {
    pipelineType: 'TICKET_TRIAGE',
    source: 'cached_dataset',
    provider: 'Cached Bugzilla + Real IT Ticket Triage Dataset',
    fetchedAt: new Date().toISOString(),
    items: [
      ...cachedBugs.slice(0, 6).map((b) => ({
        key: `BZ-${b.id}`,
        title: b.summary,
        description: `[Bugzilla Dataset · Component: ${b.component ?? 'Core'} · Status: ${b.status ?? 'RESOLVED'}] ${b.summary}`,
        category: mapBugzillaCategory(b.component ?? '', b.summary),
        priority: mapBugzillaPriority(b.priority),
        reporter: 'bugzilla-dataset',
        sourceLabel: 'Bugzilla Snapshot',
        created: new Date().toISOString(),
      })),
      ...realCsv,
    ],
  };
}

function mapStatusImpactToSeverity(impact?: string): 'P0' | 'P1' | 'P2' | 'P3' {
  switch ((impact ?? '').toLowerCase()) {
    case 'critical': return 'P0';
    case 'major': return 'P1';
    case 'minor': return 'P2';
    default: return 'P3';
  }
}

async function fetchLiveIncidents(): Promise<LiveFeedResponse> {
  type StatuspageResponse = {
    page?: { name?: string };
    incidents?: Array<{
      id: string;
      name: string;
      impact?: string;
      status?: string;
      created_at?: string;
      shortlink?: string;
      incident_updates?: Array<{ body?: string }>;
      components?: Array<{ name?: string }>;
    }>;
  };

  const results = await Promise.allSettled([
    fetchJsonSafe<StatuspageResponse>('https://www.githubstatus.com/api/v2/incidents.json'),
    fetchJsonSafe<StatuspageResponse>('https://www.cloudflarestatus.com/api/v2/incidents.json'),
  ]);

  const liveItems: Array<Record<string, unknown>> = [];
  for (const res of results) {
    if (res.status !== 'fulfilled') continue;
    const providerName = res.value.page?.name || 'Cloud Status';
    for (const inc of (res.value.incidents ?? []).slice(0, 4)) {
      const latestUpdate = inc.incident_updates?.[0]?.body ?? '';
      const comps = (inc.components ?? []).map((c) => c.name).filter(Boolean).join(', ');
      liveItems.push({
        alertId: `STATUS-${inc.id.slice(0, 8).toUpperCase()}`,
        title: `${providerName}: ${inc.name}`,
        description: [
          latestUpdate || inc.name,
          comps ? `Affected components: ${comps}.` : '',
          `Status: ${inc.status ?? 'resolved'}.`,
        ].filter(Boolean).join(' '),
        severity: mapStatusImpactToSeverity(inc.impact),
        service: comps || providerName.toLowerCase().replace(/\s+/g, '-'),
        environment: 'production',
        errorCount: inc.impact === 'critical' ? 5000 : inc.impact === 'major' ? 1200 : 180,
        firstSeen: inc.created_at ?? new Date().toISOString(),
        sourceLabel: `${providerName} Live Feed`,
        url: inc.shortlink,
      });
    }
  }

  if (liveItems.length > 0) {
    return {
      pipelineType: 'INCIDENT_RESPONSE',
      source: 'live_api',
      provider: 'GitHub Status & Cloudflare Status Live APIs',
      fetchedAt: new Date().toISOString(),
      items: liveItems,
    };
  }

  const postmortems = readExternalJson<Array<{ company: string; incident_summary: string }>>(
    'danluu_incidents_sample.json'
  ) ?? [];

  return {
    pipelineType: 'INCIDENT_RESPONSE',
    source: 'cached_dataset',
    provider: 'danluu/post-mortems Real Incident Dataset',
    fetchedAt: new Date().toISOString(),
    items: postmortems.slice(0, 8).map((pm, i) => ({
      alertId: `PM-${101 + i}`,
      title: `${pm.company} Production Outage`,
      description: pm.incident_summary,
      severity: /down|crash|all traffic|19 datacenters/i.test(pm.incident_summary) ? 'P0' : 'P1',
      service: pm.company.toLowerCase().replace(/\s+/g, '-'),
      environment: 'production',
      errorCount: 1500,
      firstSeen: new Date().toISOString(),
      sourceLabel: 'Real Postmortem Archive',
    })),
  };
}

interface GitHubActionRun {
  id: number;
  name?: string;
  path?: string;
  head_branch?: string;
  head_sha?: string;
  status?: string;
  conclusion?: string | null;
  event?: string;
  run_started_at?: string;
  updated_at?: string;
  html_url?: string;
  actor?: { login?: string };
}

interface GitHubJobsPayload {
  jobs?: Array<{
    name?: string;
    conclusion?: string | null;
    steps?: Array<{ name?: string; conclusion?: string | null }>;
  }>;
}

function classifyFailureType(text: string): 'transient_infra' | 'config_error' | 'dependency_error' | 'code_error' {
  const t = text.toLowerCase();
  if (/timeout|etimedout|network|docker|registry|rate limit|runner|503|502/.test(t)) return 'transient_infra';
  if (/env|secret|config|credential|permission|token/.test(t)) return 'config_error';
  if (/npm|install|dependency|pip|cargo|lockfile|enotfound/.test(t)) return 'dependency_error';
  return 'code_error';
}

async function fetchLiveActionRuns(repo: string, kind: 'CI_TRIAGE' | 'BUILD_DEPLOY'): Promise<LiveFeedResponse> {
  try {
    const data = await fetchJsonSafe<{ workflow_runs?: GitHubActionRun[] }>(
      `https://api.github.com/repos/${repo}/actions/runs?status=failure&per_page=8`,
      githubHeaders()
    );

    const runs = data.workflow_runs ?? [];
    const topRuns = runs.slice(0, 5);

    const enriched = await Promise.all(
      topRuns.map(async (r) => {
        let failedJobName = r.name || 'workflow-job';
        let failedStepName = 'Execution failed';
        try {
          const jobs = await fetchJsonSafe<GitHubJobsPayload>(
            `https://api.github.com/repos/${repo}/actions/runs/${r.id}/jobs?per_page=10`,
            githubHeaders(),
            4500
          );
          const badJob = (jobs.jobs ?? []).find((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out');
          if (badJob?.name) failedJobName = badJob.name;
          const badStep = badJob?.steps?.find((s) => s.conclusion === 'failure' || s.conclusion === 'timed_out');
          if (badStep?.name) failedStepName = badStep.name;
        } catch {
          // Best-effort job enrichment
        }

        const workflowFile = r.path?.split('/').pop() || r.name || 'ci.yml';
        const combinedMsg = `${workflowFile} · Job "${failedJobName}" failed at step "${failedStepName}"`;
        const errorType = classifyFailureType(combinedMsg);

        if (kind === 'CI_TRIAGE') {
          return {
            runId: `RUN-${r.id}`,
            repo,
            workflowName: workflowFile,
            branch: r.head_branch || 'main',
            commit: (r.head_sha || '').slice(0, 7) || 'unknown',
            status: r.status || 'completed',
            conclusion: r.conclusion || 'failure',
            failedTests: [`${failedJobName}::${failedStepName}`],
            totalTests: 1,
            passedTests: 0,
            isFlaky: errorType === 'transient_infra',
            errorLogs: combinedMsg,
            triggeredBy: r.actor?.login || r.event || 'github-actions',
            startedAt: r.run_started_at || new Date().toISOString(),
            htmlUrl: r.html_url,
            sourceLabel: `GitHub Actions (${repo})`,
          };
        }

        const startedMs = r.run_started_at ? new Date(r.run_started_at).getTime() : NaN;
        const endedMs = r.updated_at ? new Date(r.updated_at).getTime() : NaN;
        const durationSec = Number.isFinite(startedMs) && Number.isFinite(endedMs)
          ? Math.max(1, Math.round((endedMs - startedMs) / 1000))
          : 60;
        const env = /prod|release/i.test(`${workflowFile} ${r.head_branch ?? ''}`) ? 'production' : 'staging';

        return {
          buildId: `BUILD-${r.id}`,
          repo,
          workflow: workflowFile,
          branch: r.head_branch || 'main',
          commit: (r.head_sha || '').slice(0, 7) || 'unknown',
          status: 'failure',
          errorType,
          errorMessage: combinedMsg,
          duration: durationSec,
          environment: env,
          triggeredBy: r.actor?.login || r.event || 'github-actions',
          startedAt: r.run_started_at || new Date().toISOString(),
          htmlUrl: r.html_url,
          sourceLabel: `GitHub Actions (${repo})`,
        };
      })
    );

    if (enriched.length > 0) {
      return {
        pipelineType: kind,
        source: 'live_api',
        provider: `GitHub Actions Live API (${repo})`,
        fetchedAt: new Date().toISOString(),
        repo,
        items: enriched,
      };
    }
  } catch (err) {
    logger.warn({ err, repo, kind }, '[LIVE-FEED] GitHub Actions live fetch failed');
  }

  return {
    pipelineType: kind,
    source: 'cached_dataset',
    provider: 'Fallback Sample Dataset (GitHub API unavailable or no recent failures)',
    fetchedAt: new Date().toISOString(),
    repo,
    items: [],
  };
}

interface GitHubPullSummary {
  number: number;
  title: string;
  body: string | null;
  html_url?: string;
  created_at?: string;
  user?: { login?: string };
  head?: { ref?: string; sha?: string };
  base?: { ref?: string };
}

interface GitHubPullDetail extends GitHubPullSummary {
  changed_files?: number;
  additions?: number;
  deletions?: number;
}

async function fetchLiveMergeGatePRs(repo: string): Promise<LiveFeedResponse> {
  try {
    const pulls = await fetchJsonSafe<GitHubPullSummary[]>(
      `https://api.github.com/repos/${repo}/pulls?state=open&per_page=5`,
      githubHeaders()
    );

    const enriched = await Promise.all(
      pulls.slice(0, 4).map(async (p) => {
        let filesChanged = 1;
        let additions = 10;
        let deletions = 2;
        let touchedModules: string[] = [];
        let ciStatus: 'success' | 'failure' | 'pending' = 'success';
        let diffPreview = '';

        const [detailRes, filesRes, checksRes, diffRes] = await Promise.allSettled([
          fetchJsonSafe<GitHubPullDetail>(`https://api.github.com/repos/${repo}/pulls/${p.number}`, githubHeaders(), 4500),
          fetchJsonSafe<Array<{ filename: string }>>(`https://api.github.com/repos/${repo}/pulls/${p.number}/files?per_page=30`, githubHeaders(), 4500),
          p.head?.sha
            ? fetchJsonSafe<{ total_count: number; check_runs: Array<{ conclusion: string | null }> }>(
                `https://api.github.com/repos/${repo}/commits/${p.head.sha}/check-runs`,
                githubHeaders(),
                4500
              )
            : Promise.reject(new Error('No head SHA')),
          fetchTextSafe(`https://api.github.com/repos/${repo}/pulls/${p.number}`, { ...githubHeaders(), Accept: 'application/vnd.github.v3.diff' }, 4500),
        ]);

        if (detailRes.status === 'fulfilled') {
          filesChanged = detailRes.value.changed_files ?? filesChanged;
          additions = detailRes.value.additions ?? additions;
          deletions = detailRes.value.deletions ?? deletions;
        }
        if (filesRes.status === 'fulfilled') {
          touchedModules = filesRes.value.map((f) => f.filename);
        }
        if (checksRes.status === 'fulfilled' && checksRes.value.total_count > 0) {
          const runs = checksRes.value.check_runs ?? [];
          if (runs.some((c) => c.conclusion === 'failure' || c.conclusion === 'timed_out')) ciStatus = 'failure';
          else if (runs.some((c) => c.conclusion === null)) ciStatus = 'pending';
        }
        if (diffRes.status === 'fulfilled') {
          diffPreview = diffRes.value.slice(0, 1500);
        }

        const isHighRisk =
          filesChanged > 20 ||
          additions + deletions > 500 ||
          touchedModules.some((m) => /auth|pay|bill|sec|crypto/i.test(m));

        return {
          prNumber: p.number,
          repo,
          title: p.title,
          author: p.user?.login ?? 'contributor',
          branch: p.head?.ref ?? 'feature',
          baseBranch: p.base?.ref ?? 'main',
          filesChanged,
          additions,
          deletions,
          reviewsRequired: 1,
          ciStatus,
          riskLevel: isHighRisk ? 'high' : 'low',
          touchedModules,
          description: (p.body ?? '').slice(0, 400) || `Open Pull Request #${p.number} in ${repo}`,
          headSha: p.head?.sha ?? '',
          diffPreview,
          htmlUrl: p.html_url,
          sourceLabel: `GitHub Live PR (${repo})`,
        };
      })
    );

    if (enriched.length > 0) {
      return {
        pipelineType: 'MERGEGATE',
        source: 'live_api',
        provider: `GitHub Live Pull Requests (${repo})`,
        fetchedAt: new Date().toISOString(),
        repo,
        items: enriched,
      };
    }
  } catch (err) {
    logger.warn({ err, repo }, '[LIVE-FEED] GitHub PR live fetch failed');
  }

  return {
    pipelineType: 'MERGEGATE',
    source: 'cached_dataset',
    provider: 'Fallback Sample Dataset (GitHub API unavailable or no open PRs)',
    fetchedAt: new Date().toISOString(),
    repo,
    items: [],
  };
}

export async function getLiveFeed(
  pipelineType: LiveFeedPipelineType,
  repoParam?: string
): Promise<LiveFeedResponse> {
  const repo = parsePublicRepo(repoParam);
  const cacheKey = `${pipelineType}:${repo}`;
  const cached = feedCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  let payload: LiveFeedResponse;
  switch (pipelineType) {
    case 'TICKET_TRIAGE':
      payload = await fetchLiveTickets();
      break;
    case 'INCIDENT_RESPONSE':
      payload = await fetchLiveIncidents();
      break;
    case 'CI_TRIAGE':
      payload = await fetchLiveActionRuns(repo, 'CI_TRIAGE');
      break;
    case 'BUILD_DEPLOY':
      payload = await fetchLiveActionRuns(repo, 'BUILD_DEPLOY');
      break;
    case 'MERGEGATE':
      payload = await fetchLiveMergeGatePRs(repo);
      break;
  }

  feedCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
  return payload;
}

export function clearLiveFeedCache(): void {
  feedCache.clear();
}

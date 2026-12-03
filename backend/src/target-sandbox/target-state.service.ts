export type TargetHealthStatus = 'HEALTHY' | 'DEGRADED' | 'OUTAGE_503';

export type TargetFaultKey =
  | 'OUTAGE_DB_POOL'
  | 'CI_FLAKY_TIMEOUT'
  | 'CI_REGRESSION'
  | 'DEPLOY_TRANSIENT'
  | 'DEPLOY_PROD_CONFIG'
  | 'PR_CLEAN_DOCS'
  | 'PR_MERGE_CONFLICT'
  | 'TICKET_DNS_AUTH'
  | 'TICKET_BILLING_DISPUTE';

export interface TargetCIRun {
  runId: string;
  workflowName: string;
  branch: string;
  commit: string;
  status: 'completed' | 'in_progress';
  conclusion: 'success' | 'failure';
  failedTests: string[];
  totalTests: number;
  passedTests: number;
  isFlaky: boolean;
  errorLogs: string;
  triggeredBy: string;
  prNumber?: number;
  startedAt: string;
  completedAt: string | null;
}

export interface TargetBuild {
  buildId: string;
  workflow: string;
  branch: string;
  commit: string;
  status: 'success' | 'failure';
  errorType: 'transient_infra' | 'code_error' | 'config_error' | 'dependency_error';
  errorMessage: string;
  duration: number;
  environment: 'staging' | 'production';
  triggeredBy: string;
  startedAt: string;
}

export interface TargetPR {
  prNumber: number;
  title: string;
  author: string;
  branch: string;
  baseBranch: string;
  filesChanged: number;
  additions: number;
  deletions: number;
  reviewsRequired: number;
  ciStatus: 'success' | 'failure' | 'pending';
  riskLevel: 'low' | 'medium' | 'high';
  touchedModules: string[];
  description: string;
  headSha: string;
  diffPreview: string;
  hasMergeConflict: boolean;
  status: 'OPEN' | 'MERGED' | 'BLOCKED';
  reviewersRequested: string[];
  comments: string[];
  createdAt: string;
}

export interface TargetTicket {
  id: string;
  key: string;
  title: string;
  description: string;
  status: 'OPEN' | 'RESOLVED' | 'ESCALATED';
  priority: string;
  category: string;
  reporter: string;
  resolutionNotes: string[];
  created: string;
}

export interface TargetIncident {
  alertId: string;
  title: string;
  description: string;
  severity: 'P0' | 'P1' | 'P2' | 'P3';
  service: string;
  environment: 'production' | 'staging';
  errorCount: number;
  status: 'FIRING' | 'RESOLVED' | 'ESCALATED';
  resolutionSummary?: string;
  firstSeen: string;
  tags: Record<string, string>;
}

export interface TargetMcpActionEntry {
  id: string;
  timestamp: string;
  transport: 'MCP';
  protocol: '@modelcontextprotocol/sdk';
  toolName: string;
  args: Record<string, unknown>;
  outcome: string;
  siteHealthBefore: TargetHealthStatus;
  siteHealthAfter: TargetHealthStatus;
  durationMs: number;
}

export interface TargetCheckoutEvent {
  id: string;
  timestamp: string;
  httpStatus: number;
  latencyMs: number;
  message: string;
  orderId?: string;
}

export interface TargetSiteSnapshot {
  appName: string;
  repo: string;
  siteUrl: string;
  siteHealth: TargetHealthStatus;
  deployedRelease: {
    version: string;
    commit: string;
    environment: 'production' | 'staging';
    deployStatus: 'healthy' | 'failed';
    lastError?: string;
    releaseNotes: string;
    updatedAt: string;
  };
  services: {
    checkoutApi: {
      status: 'UP' | 'DOWN_503' | 'HIGH_LATENCY';
      errorRatePct: number;
      latencyMs: number;
      dbPoolActive: number;
      dbPoolMax: number;
      lastError?: string;
    };
    authSso: {
      status: 'UP' | 'DEGRADED';
      cacheStale: boolean;
      dnsHealthy: boolean;
      lastError?: string;
    };
    searchWorker: {
      status: 'UP' | 'OOM_RISK';
      memoryMb: number;
      maxMemoryMb: number;
    };
  };
  incidents: TargetIncident[];
  ciRuns: TargetCIRun[];
  builds: TargetBuild[];
  pullRequests: TargetPR[];
  tickets: TargetTicket[];
  mcpActionLog: TargetMcpActionEntry[];
  checkoutLog: TargetCheckoutEvent[];
}

function createBaselineState(): Omit<TargetSiteSnapshot, 'siteHealth'> {
  const now = new Date().toISOString();
  return {
    appName: 'ShopPulse Customer Portal',
    repo: 'shoppulse/shoppulse-storefront',
    siteUrl: '/customer-site',
    deployedRelease: {
      version: 'v2.4.0',
      commit: 'a81f3c2',
      environment: 'production',
      deployStatus: 'healthy',
      releaseNotes: 'Baseline stable release — checkout, SSO, and storefront live.',
      updatedAt: now,
    },
    services: {
      checkoutApi: {
        status: 'UP',
        errorRatePct: 0,
        latencyMs: 42,
        dbPoolActive: 12,
        dbPoolMax: 100,
      },
      authSso: {
        status: 'UP',
        cacheStale: false,
        dnsHealthy: true,
      },
      searchWorker: {
        status: 'UP',
        memoryMb: 410,
        maxMemoryMb: 2048,
      },
    },
    incidents: [],
    ciRuns: [
      {
        runId: 'RUN-700',
        workflowName: 'ci.yml',
        branch: 'main',
        commit: 'a81f3c2',
        status: 'completed',
        conclusion: 'success',
        failedTests: [],
        totalTests: 48,
        passedTests: 48,
        isFlaky: false,
        errorLogs: 'All 48 unit & checkout integration suites passed.',
        triggeredBy: 'shoppulse-bot',
        startedAt: now,
        completedAt: now,
      },
    ],
    builds: [
      {
        buildId: 'BUILD-800',
        workflow: 'deploy-production.yml',
        branch: 'main',
        commit: 'a81f3c2',
        status: 'success',
        errorType: 'transient_infra',
        errorMessage: 'Image built & rolled out cleanly to production.',
        duration: 38,
        environment: 'production',
        triggeredBy: 'shoppulse-bot',
        startedAt: now,
      },
    ],
    pullRequests: [
      {
        prNumber: 403,
        title: 'docs: update holiday shipping cutoff times in FAQ',
        author: 'frontend-dev',
        branch: 'docs/holiday-shipping-faq',
        baseBranch: 'staging',
        filesChanged: 1,
        additions: 14,
        deletions: 4,
        reviewsRequired: 1,
        ciStatus: 'success',
        riskLevel: 'low',
        touchedModules: ['docs/shipping-faq.md'],
        description: 'Routine FAQ update for regional delivery cutoff windows before peak traffic.',
        headSha: 'f001ab42c987',
        diffPreview: [
          'diff --git a/docs/shipping-faq.md b/docs/shipping-faq.md',
          '--- a/docs/shipping-faq.md',
          '+++ b/docs/shipping-faq.md',
          '@@ -10,2 +10,3 @@',
          '-Express orders placed before 2pm ship same day.',
          '+Express orders placed before 4pm local time ship same day.',
        ].join('\n'),
        hasMergeConflict: false,
        status: 'OPEN',
        reviewersRequested: [],
        comments: [],
        createdAt: now,
      },
    ],
    tickets: [],
    mcpActionLog: [],
    checkoutLog: [],
  };
}

class TargetStateService {
  private state = createBaselineState();
  private ticketSeq = 301;
  private versionPatch = 0;

  public computeSiteHealth(): TargetHealthStatus {
    const { checkoutApi, authSso, searchWorker } = this.state.services;
    if (checkoutApi.status === 'DOWN_503') return 'OUTAGE_503';
    if (
      checkoutApi.status === 'HIGH_LATENCY' ||
      authSso.status === 'DEGRADED' ||
      searchWorker.status === 'OOM_RISK' ||
      this.state.deployedRelease.deployStatus === 'failed'
    ) {
      return 'DEGRADED';
    }
    return 'HEALTHY';
  }

  public getSnapshot(): TargetSiteSnapshot {
    return {
      ...structuredClone(this.state),
      siteHealth: this.computeSiteHealth(),
    };
  }

  public resetAll(): TargetSiteSnapshot {
    this.state = createBaselineState();
    this.ticketSeq = 301;
    this.versionPatch = 0;
    return this.getSnapshot();
  }

  public recordMcpAction(entry: Omit<TargetMcpActionEntry, 'id' | 'timestamp' | 'transport' | 'protocol'>): void {
    this.state.mcpActionLog.unshift({
      id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      transport: 'MCP',
      protocol: '@modelcontextprotocol/sdk',
      ...entry,
    });
    if (this.state.mcpActionLog.length > 40) {
      this.state.mcpActionLog.length = 40;
    }
  }

  public simulateCustomerCheckout(promoCode?: string): { ok: boolean; httpStatus: number; orderId?: string; message: string; latencyMs: number } {
    const api = this.state.services.checkoutApi;
    const auth = this.state.services.authSso;

    if (api.status === 'DOWN_503') {
      const evt: TargetCheckoutEvent = {
        id: `chk-${Date.now()}`,
        timestamp: new Date().toISOString(),
        httpStatus: 503,
        latencyMs: api.latencyMs,
        message: api.lastError || 'HTTP 503 Service Unavailable — Checkout database connection pool exhausted',
      };
      this.state.checkoutLog.unshift(evt);
      return { ok: false, ...evt };
    }

    if (!auth.dnsHealthy || auth.cacheStale) {
      const evt: TargetCheckoutEvent = {
        id: `chk-${Date.now()}`,
        timestamp: new Date().toISOString(),
        httpStatus: 502,
        latencyMs: 1450,
        message: 'HTTP 502 Bad Gateway — Customer SSO token validation failed due to stale DNS cache',
      };
      this.state.checkoutLog.unshift(evt);
      return { ok: false, ...evt };
    }

    const orderId = `SP-${Math.floor(10000 + Math.random() * 90000)}`;
    const evt: TargetCheckoutEvent = {
      id: `chk-${Date.now()}`,
      timestamp: new Date().toISOString(),
      httpStatus: 200,
      latencyMs: api.latencyMs,
      orderId,
      message: promoCode
        ? `Order ${orderId} confirmed (promo ${promoCode} applied) on ${this.state.deployedRelease.version}`
        : `Order ${orderId} confirmed cleanly on ${this.state.deployedRelease.version}`,
    };
    this.state.checkoutLog.unshift(evt);
    if (this.state.checkoutLog.length > 15) this.state.checkoutLog.length = 15;
    return { ok: true, ...evt };
  }

  public submitCustomerTicket(params: {
    title: string;
    description: string;
    category?: string;
    priority?: string;
    reporter?: string;
  }): TargetTicket {
    const key = `SHOP-${this.ticketSeq++}`;
    const ticket: TargetTicket = {
      id: key,
      key,
      title: params.title,
      description: params.description,
      status: 'OPEN',
      priority: params.priority || 'HIGH',
      category: params.category || 'IT_SUPPORT',
      reporter: params.reporter || 'customer@shoppulse.local',
      resolutionNotes: [],
      created: new Date().toISOString(),
    };
    this.state.tickets.unshift(ticket);
    return ticket;
  }

  public injectFault(faultKey: TargetFaultKey): {
    faultKey: TargetFaultKey;
    pipelineType: 'INCIDENT_RESPONSE' | 'CI_TRIAGE' | 'BUILD_DEPLOY' | 'MERGEGATE' | 'TICKET_TRIAGE';
    targetRefId: string;
    summary: string;
    suggestedPayload: {
      pipelineType: 'INCIDENT_RESPONSE' | 'CI_TRIAGE' | 'BUILD_DEPLOY' | 'MERGEGATE' | 'TICKET_TRIAGE';
      externalTicketId?: string;
      alertId?: string;
      ticketTitle: string;
      ticketDescription: string;
      actionType: string;
      metadata: Record<string, unknown>;
    };
    snapshot: TargetSiteSnapshot;
  } {
    const now = new Date().toISOString();

    switch (faultKey) {
      case 'OUTAGE_DB_POOL': {
        this.state.services.checkoutApi = {
          status: 'DOWN_503',
          errorRatePct: 100,
          latencyMs: 4850,
          dbPoolActive: 100,
          dbPoolMax: 100,
          lastError: 'PostgreSQL connection pool exhausted (100/100 active) on checkout-db-primary',
        };
        const inc: TargetIncident = {
          alertId: 'TARGET-INC-503',
          title: 'ShopPulse Checkout API Down (HTTP 503) — DB Pool Exhausted',
          description:
            'Customer checkout returning HTTP 503 with 100% error rate. PostgreSQL idle connections exhausted (100/100); draining idle pool and restarting checkoutApi worker restores traffic.',
          severity: 'P2',
          service: 'checkoutApi',
          environment: 'staging',
          errorCount: 340,
          status: 'FIRING',
          firstSeen: now,
          tags: { target: 'shoppulse', remediation: 'drain_db_pool' },
        };
        this.upsertIncident(inc);
        return {
          faultKey,
          pipelineType: 'INCIDENT_RESPONSE',
          targetRefId: inc.alertId,
          summary: 'ShopPulse Checkout API crashed with HTTP 503 (DB pool 100/100).',
          suggestedPayload: {
            pipelineType: 'INCIDENT_RESPONSE',
            alertId: inc.alertId,
            ticketTitle: inc.title,
            ticketDescription: inc.description,
            actionType: 'slack_notification',
            metadata: { liveTarget: true, faultKey, alertId: inc.alertId },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'CI_FLAKY_TIMEOUT': {
        const run: TargetCIRun = {
          runId: 'RUN-701',
          workflowName: 'checkout-e2e.yml',
          branch: 'feature/promo-banner',
          commit: 'd441b2e',
          status: 'completed',
          conclusion: 'failure',
          failedTests: ['PromoBannerE2E.waitForRegistryImage'],
          totalTests: 32,
          passedTests: 31,
          isFlaky: true,
          errorLogs: 'ETIMEDOUT: Request to registry-1.docker.io timed out after 5000ms during intermittent network hiccup.',
          triggeredBy: 'frontend-dev',
          startedAt: now,
          completedAt: now,
        };
        this.upsertCIRun(run);
        return {
          faultKey,
          pipelineType: 'CI_TRIAGE',
          targetRefId: run.runId,
          summary: 'CI job RUN-701 failed with transient ETIMEDOUT registry timeout on feature/promo-banner.',
          suggestedPayload: {
            pipelineType: 'CI_TRIAGE',
            ticketTitle: `CI Triage: ${run.runId} on ${run.branch}`,
            ticketDescription: `${run.workflowName}: ${run.errorLogs}`,
            actionType: 'status_change',
            metadata: { liveTarget: true, faultKey, ciRunId: run.runId, branch: run.branch },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'CI_REGRESSION': {
        const run: TargetCIRun = {
          runId: 'RUN-702',
          workflowName: 'tax-calculator.yml',
          branch: 'feature/tax-calc',
          commit: 'e88c019',
          status: 'completed',
          conclusion: 'failure',
          failedTests: ['TaxCalculatorTest.computeVAT', 'CartTotalsTest.roundSubtotal'],
          totalTests: 32,
          passedTests: 30,
          isFlaky: false,
          errorLogs: 'AssertionError: Expected cart tax total 18.00 but received NaN in src/services/tax.ts:44',
          triggeredBy: 'payments-dev',
          prNumber: 404,
          startedAt: now,
          completedAt: now,
        };
        this.upsertCIRun(run);
        return {
          faultKey,
          pipelineType: 'CI_TRIAGE',
          targetRefId: run.runId,
          summary: 'Deterministic code regression RUN-702 failing VAT & subtotal unit tests on feature/tax-calc.',
          suggestedPayload: {
            pipelineType: 'CI_TRIAGE',
            ticketTitle: `CI Regression: ${run.runId} on ${run.branch}`,
            ticketDescription: `${run.workflowName}: ${run.errorLogs}`,
            actionType: 'status_change',
            metadata: { liveTarget: true, faultKey, ciRunId: run.runId, branch: run.branch },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'DEPLOY_TRANSIENT': {
        const build: TargetBuild = {
          buildId: 'BUILD-801',
          workflow: 'deploy-staging.yml',
          branch: 'release/staging',
          commit: 'b9910e4',
          status: 'failure',
          errorType: 'transient_infra',
          errorMessage: 'Docker registry timeout pulling node:22-alpine (504 Gateway Timeout from mirror); safe transient infra retry.',
          duration: 42,
          environment: 'staging',
          triggeredBy: 'release-bot',
          startedAt: now,
        };
        this.upsertBuild(build);
        return {
          faultKey,
          pipelineType: 'BUILD_DEPLOY',
          targetRefId: build.buildId,
          summary: 'Staging deploy BUILD-801 stalled on Docker registry 504 timeout.',
          suggestedPayload: {
            pipelineType: 'BUILD_DEPLOY',
            ticketTitle: `Build/Deploy: ${build.buildId}`,
            ticketDescription: `${build.workflow} [${build.environment}]: ${build.errorMessage}`,
            actionType: 'status_change',
            metadata: { liveTarget: true, faultKey, buildId: build.buildId, workflow: build.workflow },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'DEPLOY_PROD_CONFIG': {
        const build: TargetBuild = {
          buildId: 'BUILD-802',
          workflow: 'deploy-production.yml',
          branch: 'main',
          commit: 'c339a11',
          status: 'failure',
          errorType: 'config_error',
          errorMessage: 'ConfigError: Required production secret STRIPE_WEBHOOK_SECRET missing in deploy container.',
          duration: 18,
          environment: 'production',
          triggeredBy: 'release-bot',
          startedAt: now,
        };
        this.upsertBuild(build);
        this.state.deployedRelease = {
          ...this.state.deployedRelease,
          deployStatus: 'failed',
          lastError: build.errorMessage,
          updatedAt: now,
        };
        return {
          faultKey,
          pipelineType: 'BUILD_DEPLOY',
          targetRefId: build.buildId,
          summary: 'Production deploy BUILD-802 failed due to missing STRIPE_WEBHOOK_SECRET env configuration.',
          suggestedPayload: {
            pipelineType: 'BUILD_DEPLOY',
            ticketTitle: `Build/Deploy: ${build.buildId}`,
            ticketDescription: `${build.workflow} [${build.environment}]: ${build.errorMessage}`,
            actionType: 'prod_deploy',
            metadata: { liveTarget: true, faultKey, buildId: build.buildId, workflow: build.workflow },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'PR_CLEAN_DOCS': {
        const pr: TargetPR = {
          prNumber: 403,
          title: 'docs: update holiday shipping cutoff times in FAQ',
          author: 'frontend-dev',
          branch: 'docs/holiday-shipping-faq',
          baseBranch: 'staging',
          filesChanged: 1,
          additions: 14,
          deletions: 4,
          reviewsRequired: 1,
          ciStatus: 'success',
          riskLevel: 'low',
          touchedModules: ['docs/shipping-faq.md'],
          description: 'Clean documentation update with passing CI checks targeting staging.',
          headSha: 'f001ab42c987',
          diffPreview: [
            'diff --git a/docs/shipping-faq.md b/docs/shipping-faq.md',
            '--- a/docs/shipping-faq.md',
            '+++ b/docs/shipping-faq.md',
            '@@ -10,2 +10,3 @@',
            '-Express orders placed before 2pm ship same day.',
            '+Express orders placed before 4pm local time ship same day.',
          ].join('\n'),
          hasMergeConflict: false,
          status: 'OPEN',
          reviewersRequested: [],
          comments: [],
          createdAt: now,
        };
        this.upsertPR(pr);
        return {
          faultKey,
          pipelineType: 'MERGEGATE',
          targetRefId: `PR-${pr.prNumber}`,
          summary: 'Clean PR #403 ready on staging with all CI checks passing.',
          suggestedPayload: {
            pipelineType: 'MERGEGATE',
            ticketTitle: `MergeGate PR #${pr.prNumber}: ${pr.title}`,
            ticketDescription: pr.description,
            actionType: 'auto_merge_pr',
            metadata: { liveTarget: true, faultKey, prNumber: pr.prNumber, branch: pr.branch },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'PR_MERGE_CONFLICT': {
        const pr: TargetPR = {
          prNumber: 404,
          title: 'feat(payments): refactor Stripe tax rounding on checkout',
          author: 'payments-dev',
          branch: 'feature/tax-calc',
          baseBranch: 'main',
          filesChanged: 4,
          additions: 148,
          deletions: 62,
          reviewsRequired: 2,
          ciStatus: 'failure',
          riskLevel: 'high',
          touchedModules: ['payments/checkout.ts', 'src/services/tax.ts'],
          description: 'Touches protected payments module with merge conflict markers in checkout.ts and failing CI tests.',
          headSha: 'badc0de99112',
          diffPreview: [
            'diff --git a/payments/checkout.ts b/payments/checkout.ts',
            '<<<<<<< HEAD (main)',
            '+const total = Math.round(subtotal * 100);',
            '=======',
            '+const total = computeLegacyTax(subtotal);',
            '>>>>>>> feature/tax-calc',
          ].join('\n'),
          hasMergeConflict: true,
          status: 'OPEN',
          reviewersRequested: [],
          comments: [],
          createdAt: now,
        };
        this.upsertPR(pr);
        return {
          faultKey,
          pipelineType: 'MERGEGATE',
          targetRefId: `PR-${pr.prNumber}`,
          summary: 'Conflicted high-risk PR #404 targeting main (payments/checkout.ts conflict + CI failure).',
          suggestedPayload: {
            pipelineType: 'MERGEGATE',
            ticketTitle: `MergeGate PR #${pr.prNumber}: ${pr.title}`,
            ticketDescription: pr.description,
            actionType: 'auto_merge_pr',
            metadata: { liveTarget: true, faultKey, prNumber: pr.prNumber, branch: pr.branch },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'TICKET_DNS_AUTH': {
        this.state.services.authSso = {
          status: 'DEGRADED',
          cacheStale: true,
          dnsHealthy: false,
          lastError: 'Stale DNS cache & SSO token validation timeout for customer login',
        };
        const t = this.submitCustomerTicket({
          title: 'VPN & Customer SSO Portal Login Failing (DNS Cache Stale)',
          description:
            'Customers and support agents receive 502 Bad Gateway on SSO login. Flushing DNS resolver cache and resetting SSO token cache restores login immediately.',
          category: 'IT_SUPPORT',
          priority: 'HIGH',
          reporter: 'support-lead@shoppulse.local',
        });
        return {
          faultKey,
          pipelineType: 'TICKET_TRIAGE',
          targetRefId: t.key,
          summary: `Opened live customer SSO/DNS ticket ${t.key} (authSso degraded on Customer Site).`,
          suggestedPayload: {
            pipelineType: 'TICKET_TRIAGE',
            externalTicketId: t.key,
            ticketTitle: t.title,
            ticketDescription: t.description,
            actionType: 'slack_notification',
            metadata: { liveTarget: true, faultKey, category: 'IT_SUPPORT', ticketId: t.key },
          },
          snapshot: this.getSnapshot(),
        };
      }

      case 'TICKET_BILLING_DISPUTE': {
        const t = this.submitCustomerTicket({
          title: 'Double Charged $420 on Order #SP-9012',
          description:
            'Customer claims credit card was billed twice for Order #SP-9012. Requires finance audit and payment reversal confirmation.',
          category: 'BILLING',
          priority: 'CRITICAL',
          reporter: 'vip-buyer@example.com',
        });
        return {
          faultKey,
          pipelineType: 'TICKET_TRIAGE',
          targetRefId: t.key,
          summary: `Opened live billing dispute ticket ${t.key} ($420 double charge).`,
          suggestedPayload: {
            pipelineType: 'TICKET_TRIAGE',
            externalTicketId: t.key,
            ticketTitle: t.title,
            ticketDescription: t.description,
            actionType: 'jira_comment',
            metadata: { liveTarget: true, faultKey, category: 'BILLING', ticketId: t.key },
          },
          snapshot: this.getSnapshot(),
        };
      }
    }
  }

  // ── MCP Repair Mutations (called exclusively by Target MCP Server) ─────────

  public getTicket(ticketId?: string): TargetTicket {
    const match =
      (ticketId ? this.state.tickets.find((t) => t.key === ticketId || t.id === ticketId) : undefined) ??
      this.state.tickets.find((t) => t.status === 'OPEN') ??
      this.state.tickets[0];
    if (match) return match;
    return this.submitCustomerTicket({
      title: 'ShopPulse Customer Portal SSO & DNS Check',
      description: 'Verify ShopPulse auth SSO resolver health and clear stale edge session cache.',
      category: 'IT_SUPPORT',
      priority: 'MEDIUM',
    });
  }

  public repairPortalDnsAndCloseTicket(ticketId: string, resolutionSummary: string): Record<string, unknown> {
    this.state.services.authSso = {
      status: 'UP',
      cacheStale: false,
      dnsHealthy: true,
    };
    const ticket = this.state.tickets.find((t) => t.key === ticketId || t.id === ticketId);
    if (ticket) {
      ticket.status = 'RESOLVED';
      ticket.resolutionNotes.push(resolutionSummary);
    }
    return {
      repaired: true,
      ticketId,
      authSsoStatus: this.state.services.authSso.status,
      siteHealth: this.computeSiteHealth(),
    };
  }

  public commentAndUpdateTicket(
    ticketId: string,
    status: 'RESOLVED' | 'ESCALATED',
    comment: string
  ): Record<string, unknown> {
    const ticket = this.state.tickets.find((t) => t.key === ticketId || t.id === ticketId);
    if (ticket) {
      ticket.status = status;
      ticket.resolutionNotes.push(comment);
    }
    return {
      updated: Boolean(ticket),
      ticketId,
      status: ticket?.status ?? status,
      siteHealth: this.computeSiteHealth(),
    };
  }

  public getIncident(alertId?: string): TargetIncident {
    const match =
      (alertId ? this.state.incidents.find((i) => i.alertId === alertId) : undefined) ??
      this.state.incidents.find((i) => i.status === 'FIRING') ??
      this.state.incidents[0];
    if (match) return match;
    return {
      alertId: alertId || 'TARGET-INC-200',
      title: 'ShopPulse Edge Latency Check',
      description: 'No active outage firing; baseline health verification on checkoutApi.',
      severity: 'P3',
      service: 'checkoutApi',
      environment: 'staging',
      errorCount: 1,
      status: 'FIRING',
      firstSeen: new Date().toISOString(),
      tags: { target: 'shoppulse' },
    };
  }

  public drainDbPoolAndRestart(incidentId: string, reason?: string): Record<string, unknown> {
    this.state.services.checkoutApi = {
      status: 'UP',
      errorRatePct: 0,
      latencyMs: 38,
      dbPoolActive: 14,
      dbPoolMax: 100,
    };
    const inc = this.state.incidents.find((i) => i.alertId === incidentId);
    if (inc) {
      inc.status = 'RESOLVED';
      inc.resolutionSummary = reason || 'Drained exhausted PostgreSQL connections & restarted checkoutApi worker.';
    }
    return {
      remediated: true,
      incidentId,
      checkoutApi: this.state.services.checkoutApi,
      siteHealth: this.computeSiteHealth(),
    };
  }

  public rollbackDeployment(incidentId: string, reason?: string): Record<string, unknown> {
    const now = new Date().toISOString();
    this.state.deployedRelease = {
      ...this.state.deployedRelease,
      deployStatus: 'healthy',
      lastError: undefined,
      releaseNotes: reason || 'Rolled back faulty release configuration and restored stable artifact.',
      updatedAt: now,
    };
    this.state.services.checkoutApi = {
      status: 'UP',
      errorRatePct: 0,
      latencyMs: 40,
      dbPoolActive: 12,
      dbPoolMax: 100,
    };
    const inc = this.state.incidents.find((i) => i.alertId === incidentId);
    if (inc) {
      inc.status = 'RESOLVED';
      inc.resolutionSummary = reason || 'Automated deployment rollback completed.';
    }
    return {
      rolledBack: true,
      incidentId,
      deployedRelease: this.state.deployedRelease,
      siteHealth: this.computeSiteHealth(),
    };
  }

  public escalateIncident(incidentId: string, note: string): Record<string, unknown> {
    const inc = this.state.incidents.find((i) => i.alertId === incidentId);
    if (inc) {
      inc.status = 'ESCALATED';
      inc.resolutionSummary = note;
    }
    return { escalated: Boolean(inc), incidentId, siteHealth: this.computeSiteHealth() };
  }

  public getCIRun(runId?: string): TargetCIRun {
    return (
      (runId ? this.state.ciRuns.find((r) => r.runId === runId) : undefined) ??
      this.state.ciRuns.find((r) => r.conclusion === 'failure') ??
      this.state.ciRuns[0]
    );
  }

  public retryCIJob(runId: string): Record<string, unknown> {
    const run = this.state.ciRuns.find((r) => r.runId === runId);
    if (run) {
      run.conclusion = 'success';
      run.passedTests = run.totalTests;
      run.failedTests = [];
      run.errorLogs = 'Re-run passed cleanly after transient network flake cleared.';
      run.completedAt = new Date().toISOString();
    }
    return {
      retried: true,
      newRunId: `${runId}-retry`,
      conclusion: run?.conclusion ?? 'success',
    };
  }

  public blockCIRegression(runId: string, reason: string): Record<string, unknown> {
    const run = this.state.ciRuns.find((r) => r.runId === runId);
    if (run?.prNumber) {
      const pr = this.state.pullRequests.find((p) => p.prNumber === run.prNumber);
      if (pr) {
        pr.ciStatus = 'failure';
        pr.status = 'BLOCKED';
        pr.comments.push(`Blocked by CI Triage: ${reason}`);
      }
    }
    return { blocked: true, runId, reason };
  }

  public getBuild(buildId?: string): TargetBuild {
    return (
      (buildId ? this.state.builds.find((b) => b.buildId === buildId) : undefined) ??
      this.state.builds.find((b) => b.status === 'failure') ??
      this.state.builds[0]
    );
  }

  public retryDeployBuild(buildId: string): Record<string, unknown> {
    const now = new Date().toISOString();
    const build = this.state.builds.find((b) => b.buildId === buildId);
    if (build) {
      build.status = 'success';
      build.errorMessage = 'Retry succeeded; container image built and verified healthy.';
    }
    this.versionPatch += 1;
    this.state.deployedRelease = {
      version: `v2.4.${this.versionPatch}`,
      commit: build?.commit ?? 'b9910e4',
      environment: build?.environment ?? 'staging',
      deployStatus: 'healthy',
      releaseNotes: `Build ${buildId} recovered and deployed cleanly via MCP.`,
      updatedAt: now,
    };
    return {
      retried: true,
      newBuildId: `${buildId}-retry`,
      deployedRelease: this.state.deployedRelease,
      siteHealth: this.computeSiteHealth(),
    };
  }

  public escalateBuild(buildId: string, reason: string): Record<string, unknown> {
    const build = this.state.builds.find((b) => b.buildId === buildId);
    if (build) {
      this.state.deployedRelease = {
        ...this.state.deployedRelease,
        deployStatus: 'failed',
        lastError: reason,
        updatedAt: new Date().toISOString(),
      };
    }
    return { escalated: true, buildId, reason, siteHealth: this.computeSiteHealth() };
  }

  public getPR(prNumber?: number): TargetPR {
    return (
      (prNumber ? this.state.pullRequests.find((p) => p.prNumber === prNumber) : undefined) ??
      this.state.pullRequests.find((p) => p.status === 'OPEN') ??
      this.state.pullRequests[0]
    );
  }

  public mergePR(prNumber: number): Record<string, unknown> {
    const pr = this.state.pullRequests.find((p) => p.prNumber === prNumber);
    if (!pr) return { success: false, error: `PR #${prNumber} not found` };
    if (pr.hasMergeConflict) {
      pr.status = 'BLOCKED';
      pr.comments.push('Merge rejected by MCP server: unresolved merge conflict markers detected.');
      return { success: false, error: 'MERGE_CONFLICT', prNumber };
    }
    const now = new Date().toISOString();
    pr.status = 'MERGED';
    pr.comments.push('Auto-merged safely by NexAgent MergeGate via MCP.');
    this.versionPatch += 1;
    this.state.deployedRelease = {
      version: `v2.4.${this.versionPatch}`,
      commit: pr.headSha.slice(0, 7),
      environment: pr.baseBranch === 'main' ? 'production' : 'staging',
      deployStatus: 'healthy',
      releaseNotes: `Merged PR #${pr.prNumber}: ${pr.title}`,
      updatedAt: now,
    };
    return {
      success: true,
      mergeCommit: pr.headSha,
      prNumber,
      deployedRelease: this.state.deployedRelease,
      siteHealth: this.computeSiteHealth(),
    };
  }

  public blockPRConflict(prNumber: number, reason: string, reviewers: string[] = ['senior-dev-team']): Record<string, unknown> {
    const pr = this.state.pullRequests.find((p) => p.prNumber === prNumber);
    if (pr) {
      pr.status = 'BLOCKED';
      pr.reviewersRequested = Array.from(new Set([...pr.reviewersRequested, ...reviewers]));
      pr.comments.push(`NexAgent MergeGate Hold: ${reason}`);
    }
    return { blocked: true, prNumber, reviewersRequested: pr?.reviewersRequested ?? reviewers, reason };
  }

  private upsertIncident(inc: TargetIncident): void {
    const idx = this.state.incidents.findIndex((i) => i.alertId === inc.alertId);
    if (idx >= 0) this.state.incidents[idx] = inc;
    else this.state.incidents.unshift(inc);
  }

  private upsertCIRun(run: TargetCIRun): void {
    const idx = this.state.ciRuns.findIndex((r) => r.runId === run.runId);
    if (idx >= 0) this.state.ciRuns[idx] = run;
    else this.state.ciRuns.unshift(run);
  }

  private upsertBuild(build: TargetBuild): void {
    const idx = this.state.builds.findIndex((b) => b.buildId === build.buildId);
    if (idx >= 0) this.state.builds[idx] = build;
    else this.state.builds.unshift(build);
  }

  private upsertPR(pr: TargetPR): void {
    const idx = this.state.pullRequests.findIndex((p) => p.prNumber === pr.prNumber);
    if (idx >= 0) this.state.pullRequests[idx] = pr;
    else this.state.pullRequests.unshift(pr);
  }
}

export const targetStateService = new TargetStateService();

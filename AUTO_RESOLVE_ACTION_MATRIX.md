# AUTO_RESOLVE Action Matrix

Quick reference for what actually happens when AUTO_RESOLVE fires.

## Incident Response Pipeline

| Issue Type | Detection Pattern | Action Taken | Target Channel |
|------------|-------------------|--------------|----------------|
| **Database Outage** | "database", "postgres", "connection pool", "query timeout" + errorCount > 50 | `AUTO_REMEDIATION_REQUESTED` - Request DB pool restart | `#it-automation` |
| **Deployment Issue** | "deploy", "release", "rollout", "artifact", "build" + severity P2 | `ROLLBACK_REVIEW_REQUESTED` - Request rollback review | `#it-automation` |
| **Generic Infrastructure** | Any other incident | `IT_TICKET_FORWARDED` - Forward structured diagnostic | `#it-triage` |
| **Live Target (MCP)** | `liveTarget=true` + database issue | `target_drain_db_pool_and_restart` - Drain pool & restart API | Direct MCP |
| **Live Target (MCP)** | `liveTarget=true` + deploy issue | `target_rollback_deployment` - Rollback broken release | Direct MCP |

---

## Ticket Triage Pipeline

| Ticket Type | Detection Pattern | Action Taken | Target Channel |
|-------------|-------------------|--------------|----------------|
| **Password Reset** | "password", "forgot", "reset", "locked out" | `PASSWORD_RESET_REQUESTED` | `#it-identity` |
| **Access Request** | "access", "permission", "vpn", "credentials" | `ACCESS_GRANT_REQUESTED` | `#it-access` |
| **Hardware Support** | "hardware", "laptop", "monitor", "printer", "device" | `HARDWARE_SUPPORT_REQUESTED` | `#it-hardware` |
| **Generic IT Ticket** | Any other ticket | `MANUAL_REVIEW` | `#it-triage` |
| **Live Target (MCP)** | `liveTarget=true` + network/DNS issue | `target_repair_portal_dns_and_close_ticket` | Direct MCP |

---

## CI Triage Pipeline

| Issue Type | Detection Pattern | Action Taken | Transport |
|------------|-------------------|--------------|-----------|
| **Flaky Test** | Low CCEP score (< threshold) | `retryFailedTests()` - Trigger new CI run | GitHub API |
| **Code Regression** | High CCEP score (>= threshold) | `blockPR()` - Block PR, alert developer | GitHub API |
| **Live Target (MCP)** | `liveTarget=true` + flaky | `target_retry_ci_job` | Direct MCP |
| **Live Target (MCP)** | `liveTarget=true` + regression | `target_block_ci_regression` | Direct MCP |

---

## Build Deploy Pipeline

| Issue Type | Detection Pattern | Action Taken | Transport |
|------------|-------------------|--------------|-----------|
| **Transient Build Failure** | Low CCEP score (< threshold) | `retryBuild()` - Retry container build | CI/CD API |
| **Config/Code Failure** | High CCEP score (>= threshold) | `freezeDeployment()` - Freeze rollout | CI/CD API |
| **Live Target (MCP)** | `liveTarget=true` + transient | `target_retry_deploy_build` | Direct MCP |
| **Live Target (MCP)** | `liveTarget=true` + broken | `target_escalate_build` | Direct MCP |

---

## Merge Gate Pipeline

| PR Condition | Detection Pattern | Action Taken | Transport |
|--------------|-------------------|--------------|-----------|
| **Clean PR** | Low CCEP score (< threshold) | `mergePR()` - Squash merge PR | GitHub API |
| **High-Risk PR** | High CCEP score (>= threshold) | `blockPR()` - Hold for senior review | GitHub API |
| **Live Target (MCP)** | `liveTarget=true` + clean | `target_merge_pr` | Direct MCP |
| **Live Target (MCP)** | `liveTarget=true` + risky | `target_block_pr_conflict` | Direct MCP |

---

## Message Format

### Incident Response Example
```
Channel: #it-automation
Severity: WARNING

AUTO-RESOLVE: Automated DB connection pool restart requested for INC-8891
Service: checkout-api | Severity: P2
```

### Ticket Triage Example
```
Channel: #it-identity
Severity: MEDIUM

AUTO-RESOLVE Request [P3]:
Ticket: HELP-5023
Type: PASSWORD_RESET_REQUESTED
Service: active-directory
Recommended Action: Reset password for user@example.com via identity portal

CCEP Score: 0.1832 — Safe to execute
```

---

## Decision Flow

```
Alert/Ticket Received
       ↓
CCEP Score Calculation
       ↓
  Score < Threshold?
       ↓
  ┌─── YES (AUTO_RESOLVE)
  │        ↓
  │   Pattern Match Issue Type
  │        ↓
  │   ┌─────────┬──────────┬──────────┐
  │   ↓         ↓          ↓          ↓
  │  Database  Deploy   Password   Hardware
  │   Issue     Issue    Reset     Issue
  │    ↓         ↓          ↓          ↓
  │  #it-auto  #it-auto  #it-identity  #it-hardware
  │    ↓         ↓          ↓          ↓
  │  Request   Request   Request     Request
  │  Restart   Rollback  Reset       Support
  │
  └─── NO (ESCALATE)
           ↓
     Standard Escalation Flow
     (PagerDuty, #sre-oncall, etc.)
```

---

## Configuration

### IT Channel Mapping (Customizable)
```typescript
// incident-response.pipeline.ts
const IT_CHANNELS = {
  DATABASE: '#it-automation',
  DEPLOYMENT: '#it-automation',
  GENERIC: '#it-triage'
};

// ticket-triage.pipeline.ts
const TICKET_CHANNELS = {
  PASSWORD_RESET: '#it-identity',
  ACCESS_REQUEST: '#it-access',
  HARDWARE: '#it-hardware',
  MANUAL_REVIEW: '#it-triage'
};
```

### Pattern Matchers (Extendable)
```typescript
// Add new patterns
const isNetworkIssue = /network|dns|vpn|firewall|connectivity/i.test(ticketText);
const isStorageIssue = /disk|storage|volume|s3|backup/i.test(ticketText);
```

---

## Metrics to Track

1. **AUTO_RESOLVE Success Rate**
   - % of AUTO_RESOLVE actions that actually resolved the issue
   - Time to resolution after AUTO_RESOLVE fires

2. **Channel Distribution**
   - How many alerts go to each IT channel
   - Which patterns are most common

3. **False Positives**
   - AUTO_RESOLVE fired but action was wrong
   - Pattern matcher improvements needed

4. **IT Team Response Time**
   - How quickly IT teams act on AUTO_RESOLVE requests
   - Compare to manual escalation baseline

---

## Deployment Notes

✅ **No breaking changes** - ESCALATE flow unchanged
✅ **Additive only** - New actions added, old code paths preserved  
✅ **Safe rollback** - Can disable by setting all patterns to empty
✅ **Observable** - All actions logged with structured metadata

**Next:** Test with staging incidents before production rollout

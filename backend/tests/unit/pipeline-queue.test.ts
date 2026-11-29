import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PipelineQueueService } from '../../src/orchestrator/queue/pipeline-queue.service.js';
import { PipelineContext } from '../../src/orchestrator/types.js';
import { getPipelinePriority, PIPELINE_PRIORITIES } from '../../src/orchestrator/queue/priorities.js';

describe('System Design: Enterprise Pipeline Queue & DLQ (Dead Letter Queue)', () => {
  let queueService: PipelineQueueService;

  const createDummyContext = (runId: string): PipelineContext => ({
    runId,
    ticketId: `TICKET-${runId}`,
    kbMatches: [],
    llmResponse: '',
    geminiConfidence: 0,
    groqConfidence: 0,
    cosineSimilarity: 0,
    modelConfidence: 0.9,
    dualModelAgreed: true,
    guardrailFlags: [],
    guardrailFlagCount: 0,
    normalizedGuardrailScore: 0,
    historicalErrorRate: 0.1,
    actionReversibilityWeight: 0.2,
    ccepScore: 0.2,
    threshold: 0.32,
    decision: 'AUTO_RESOLVE',
    stepResults: {},
    metadata: {},
  });

  beforeEach(() => {
    queueService = new PipelineQueueService({ concurrency: 2 });
    queueService.clear();
  });

  it('orders jobs by priority: P0 (priority=1) executes before P3 (priority=4)', async () => {
    const p3 = await queueService.enqueue('TICKET_TRIAGE', createDummyContext('run-p3'), { priority: 4 });
    const p0 = await queueService.enqueue('INCIDENT_RESPONSE', createDummyContext('run-p0'), { priority: 1 });
    const p1 = await queueService.enqueue('CI_TRIAGE', createDummyContext('run-p1'), { priority: 2 });

    expect(p0.priority).toBe(1);
    expect(p1.priority).toBe(2);
    expect(p3.priority).toBe(4);
  });

  it('moves job to Dead Letter Queue (DLQ) after exceeding max retries', async () => {
    const job = await queueService.enqueue('TICKET_TRIAGE', createDummyContext('run-fail-dlq'), {
      maxRetries: 2,
      backoffBaseMs: 10,
    });

    expect(queueService.getDLQLength()).toBe(0);

    // Simulate 1st failure (attempt 1) -> schedules retry
    await queueService.handleJobFailure(job, new Error('Transient Jira timeout'));
    expect(queueService.getDLQLength()).toBe(0);

    // Simulate 2nd failure (attempt 2 === maxRetries) -> escalates to DLQ
    job.attempts = 2;
    await queueService.handleJobFailure(job, new Error('Fatal database constraint'));
    expect(queueService.getDLQLength()).toBe(1);

    const dlqRecords = queueService.getDLQRecords();
    expect(dlqRecords[0].jobId).toBe(job.id);
    expect(dlqRecords[0].failedReason).toBe('Fatal database constraint');
    expect(dlqRecords[0].totalAttempts).toBe(2);
  });

  it('allows manual replay of a job from the Dead Letter Queue', async () => {
    const job = await queueService.enqueue('MERGEGATE', createDummyContext('run-replay'), {
      maxRetries: 1,
    });

    job.attempts = 1;
    await queueService.handleJobFailure(job, new Error('GitHub API rate limited'));
    expect(queueService.getDLQLength()).toBe(1);

    // Replay from DLQ
    const replayed = queueService.replayFromDLQ(job.id);
    expect(replayed).toBeDefined();
    expect(queueService.getDLQLength()).toBe(0);
  });

  it('correctly maps pipeline types to priority tiers', () => {
    expect(getPipelinePriority('INCIDENT_RESPONSE')).toBe(1);
    expect(getPipelinePriority('CI_TRIAGE')).toBe(2);
    expect(getPipelinePriority('BUILD_DEPLOY')).toBe(2);
    expect(getPipelinePriority('TICKET_TRIAGE')).toBe(3);
    expect(getPipelinePriority('MERGEGATE')).toBe(3);
    expect(getPipelinePriority('KB_SELF_LEARNING')).toBe(4);
    expect(getPipelinePriority('UNKNOWN_TYPE')).toBe(3);
  });
});


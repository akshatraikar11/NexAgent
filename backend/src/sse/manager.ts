import { Response, Request } from 'express';
import { createSession, Session, Channel } from 'better-sse';
import { logger } from '../utils/logger.js';

export interface SSEEventData {
  runId: string;
  stepName: string;
  status: 'STARTED' | 'COMPLETED' | 'RETRYING' | 'FAILED';
  timestamp: string;
  data?: unknown;
}

const MAX_HISTORY_PER_RUN = 200;

class SSEManager {
  private channels: Map<string, Channel> = new Map();
  private cleanupTimers: Map<string, NodeJS.Timeout> = new Map();
  private eventHistory: Map<string, SSEEventData[]> = new Map();

  public getOrCreateChannel(runId: string): Channel {
    const pendingTimer = this.cleanupTimers.get(runId);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this.cleanupTimers.delete(runId);
    }

    let channel = this.channels.get(runId);
    if (!channel) {
      channel = new Channel();
      this.channels.set(runId, channel);
    }
    return channel;
  }

  public async registerSession(runId: string, req: Request, res: Response): Promise<Session> {
    const session = await createSession(req, res);
    const channel = this.getOrCreateChannel(runId);

    // Synchronously replay buffered events emitted before this client opened EventSource
    // (critical when fast mock/shadow steps complete before the browser connects).
    const history = this.eventHistory.get(runId);
    if (history && history.length > 0) {
      for (const pastEvent of [...history]) {
        session.push(pastEvent, 'pipeline-update');
      }
    }

    channel.register(session);

    session.on('disconnected', () => {
      logger.info(`[SSE] Session disconnected for runId: ${runId}`);
    });

    return session;
  }

  public emitEvent(runId: string, event: SSEEventData): void {
    let history = this.eventHistory.get(runId);
    if (!history) {
      history = [];
      this.eventHistory.set(runId, history);
    }
    if (history.length >= MAX_HISTORY_PER_RUN) {
      history.shift();
    }
    history.push(event);

    const channel = this.channels.get(runId);
    if (channel) {
      channel.broadcast(event, 'pipeline-update');
    }
  }

  public scheduleCleanup(runId: string, delayMs = 30_000): void {
    const existing = this.cleanupTimers.get(runId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.cleanupTimers.delete(runId);
      this.cleanupChannel(runId);
    }, delayMs);
    timer.unref?.();
    this.cleanupTimers.set(runId, timer);
  }

  public cleanupChannel(runId: string): void {
    const existing = this.cleanupTimers.get(runId);
    if (existing) {
      clearTimeout(existing);
      this.cleanupTimers.delete(runId);
    }
    if (this.channels.has(runId)) {
      this.channels.delete(runId);
    }
    this.eventHistory.delete(runId);
  }

  public getActiveChannelCount(): number {
    return this.channels.size;
  }
}

export const sseManager = new SSEManager();

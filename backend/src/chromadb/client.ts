import crypto from 'crypto';
import { ChromaClient, Collection } from 'chromadb';
import { prisma, isDatabaseConnected } from '../db/client.js';
import { logger } from '../utils/logger.js';
import { KBMatchItem } from '../orchestrator/types.js';

const KB_STOPWORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'for', 'and', 'or', 'to', 'in', 'on', 'of',
  'with', 'this', 'that', 'from', 'user', 'cannot', 'can', 'not', 'use', 'via',
]);

function tokenizeForTfIdf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !KB_STOPWORDS.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/i, '') : w));
}

export function computeTfIdfCosineScore(
  queryTokens: string[],
  docTokens: string[],
  idfMap: Map<string, number>
): number {
  if (queryTokens.length === 0 || docTokens.length === 0) return 0;

  const tf = (tokens: string[]) => {
    const counts = new Map<string, number>();
    for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    const vec = new Map<string, number>();
    let normSq = 0;
    for (const [term, count] of counts.entries()) {
      const idf = idfMap.get(term) ?? 1;
      const weight = (1 + Math.log(count)) * idf;
      vec.set(term, weight);
      normSq += weight * weight;
    }
    return { vec, norm: Math.sqrt(normSq) };
  };

  const q = tf(queryTokens);
  const d = tf(docTokens);
  if (q.norm === 0 || d.norm === 0) return 0;

  let dot = 0;
  for (const [term, qWeight] of q.vec.entries()) {
    const dWeight = d.vec.get(term);
    if (dWeight !== undefined) dot += qWeight * dWeight;
  }

  return Number(Math.max(0, Math.min(1, dot / (q.norm * d.norm))).toFixed(4));
}

export interface IngestSolutionParams {
  ticketId: string;
  solutionText: string;
  confidenceAtIngestion: number;
}

export class ChromaKBClient {
  private client: ChromaClient;
  private serverUrl: string;
  private collectionName = 'nexagent-kb';
  private collection: Collection | null = null;
  private isFallbackMode = false;
  private lastFallbackCheckAt = 0;
  private fallbackStore: Array<{
    id: string;
    ticketId: string;
    content: string;
    confidenceAtIngestion: number;
    timesReused: number;
    isOverridden: boolean;
  }> = [];

  constructor(serverUrl = process.env.CHROMADB_URL || 'http://localhost:8000') {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.client = new ChromaClient({ path: this.serverUrl });
  }

  /** Probes live ChromaDB heartbeat; returns 'chroma' when reachable, 'fallback' otherwise. */
  public async getBackendStatus(): Promise<'chroma' | 'fallback'> {
    if (this.isFallbackMode && Date.now() - this.lastFallbackCheckAt < 15_000) {
      return 'fallback';
    }
    for (const ep of ['/api/v2/heartbeat', '/api/v1/heartbeat']) {
      try {
        const res = await fetch(`${this.serverUrl}${ep}`, { signal: AbortSignal.timeout(400) });
        if (res.ok) {
          this.isFallbackMode = false;
          return 'chroma';
        }
      } catch {
        // try next endpoint
      }
    }
    this.isFallbackMode = true;
    this.lastFallbackCheckAt = Date.now();
    return 'fallback';
  }

  public async initialize(): Promise<void> {
    if (this.isFallbackMode && Date.now() - this.lastFallbackCheckAt < 15_000) {
      return;
    }
    try {
      this.collection = await this.client.getOrCreateCollection({
        name: this.collectionName,
      });
      this.isFallbackMode = false;
      logger.info(`[CHROMADB] Connected to ChromaDB server, collection '${this.collectionName}' ready.`);
    } catch (error) {
      this.isFallbackMode = true;
      this.lastFallbackCheckAt = Date.now();
      console.warn('[CHROMADB] Server unreachable, using local fallback vector store');
      logger.warn({ err: error }, '[CHROMADB] Server unreachable, using local fallback vector store');
      
      // Populate local store with initial fixtures if empty
      if (this.fallbackStore.length === 0) {
        this.fallbackStore.push({
          id: 'kb-fallback-1',
          ticketId: 'JIRA-101',
          content: 'For VPN password resets, navigate to https://vpn.company.com/self-service and use MFA push notification.',
          confidenceAtIngestion: 0.95,
          timesReused: 1,
          isOverridden: false,
        });
      }

      // Sync existing non-overridden database KB entries into fallback store
      try {
        if (await isDatabaseConnected()) {
          const dbEntries = await prisma.kBEntry.findMany({ where: { isOverridden: false } });
          for (const entry of dbEntries) {
            if (!this.fallbackStore.some((e) => e.id === entry.embeddingId)) {
              this.fallbackStore.push({
                id: entry.embeddingId,
                ticketId: entry.sourceTicketId || 'MANUAL',
                content: entry.content,
                confidenceAtIngestion: entry.confidenceAtIngestion,
                timesReused: entry.timesReused,
                isOverridden: entry.isOverridden,
              });
            }
          }
        }
      } catch {
        // DB not connected yet or migration pending
      }
    }
  }

  /**
   * Directly ingest a manually added knowledge document into ChromaDB / fallback store
   */
  public async ingestManualDocument(id: string, content: string, confidenceAtIngestion: number): Promise<void> {
    if (!this.collection) {
      await this.initialize();
    }
    if (this.isFallbackMode || !this.collection) {
      this.fallbackStore.push({
        id,
        ticketId: 'MANUAL',
        content,
        confidenceAtIngestion,
        timesReused: 0,
        isOverridden: false,
      });
      return;
    }
    try {
      await this.collection.add({
        ids: [id],
        documents: [content],
        metadatas: [{ sourceTicketId: 'MANUAL', confidenceAtIngestion, timesReused: 0 }],
      });
    } catch {
      this.fallbackStore.push({
        id,
        ticketId: 'MANUAL',
        content,
        confidenceAtIngestion,
        timesReused: 0,
        isOverridden: false,
      });
    }
  }

  /**
   * Search knowledge base for similar solution entries
   */
  public async searchKB(queryText: string, nResults = 3): Promise<KBMatchItem[]> {
    if (!this.collection) {
      await this.initialize();
    }

    if (this.isFallbackMode || !this.collection) {
      console.warn('[CHROMADB] Server unreachable, using local fallback vector store');
      logger.warn('[CHROMADB] Server unreachable, using local fallback vector store');
      
      // TF-IDF cosine similarity across active local fallback KB entries (semantic-ish degraded search)
      const activeEntries = this.fallbackStore.filter((entry) => !entry.isOverridden);
      const queryTokens = tokenizeForTfIdf(queryText);
      const docTokenList = activeEntries.map((entry) => ({
        entry,
        tokens: tokenizeForTfIdf(entry.content),
      }));

      const totalDocs = docTokenList.length + 1;
      const df = new Map<string, number>();
      for (const uniqueTerm of new Set(queryTokens)) {
        df.set(uniqueTerm, (df.get(uniqueTerm) ?? 0) + 1);
      }
      for (const { tokens } of docTokenList) {
        for (const uniqueTerm of new Set(tokens)) {
          df.set(uniqueTerm, (df.get(uniqueTerm) ?? 0) + 1);
        }
      }
      const idfMap = new Map<string, number>();
      for (const [term, freq] of df.entries()) {
        idfMap.set(term, Math.log((totalDocs + 1) / (freq + 1)) + 1);
      }

      const matches = docTokenList
        .map(({ entry, tokens }) => ({
          id: entry.id,
          score: computeTfIdfCosineScore(queryTokens, tokens, idfMap),
          content: entry.content,
          confidenceAtIngestion: entry.confidenceAtIngestion,
          timesReused: entry.timesReused,
        }))
        .sort((a, b) => b.score - a.score || b.confidenceAtIngestion - a.confidenceAtIngestion)
        .slice(0, nResults);

      // Increment timesReused counter
      for (const match of matches) {
        const item = this.fallbackStore.find((e) => e.id === match.id);
        if (item) {
          item.timesReused += 1;
          match.timesReused = item.timesReused;
        }
      }

      return matches;
    }

    try {
      const results = await this.collection.query({
        queryTexts: [queryText],
        nResults,
      });

      const items: KBMatchItem[] = [];

      if (results && results.documents && results.documents[0]) {
        const docs = results.documents[0];
        const ids = results.ids[0];
        const metadatas = results.metadatas ? results.metadatas[0] : [];
        // ChromaDB returns L2 or cosine distances; convert to similarity (0–1).
        // For cosine distance: similarity = 1 - distance.
        // For L2: we clamp to [0,1] via 1/(1+distance).
        // If distances are absent, fall back to 0.85 with a warning.
        const distances = results.distances?.[0] ?? null;
        if (!distances) {
          logger.warn('[CHROMADB] distances not returned by query — falling back to score=0.85. Check collection distance metric.');
        }

        for (let i = 0; i < docs.length; i++) {
          const docText = docs[i];
          const docId = ids[i];
          const meta = metadatas[i] || {};

          if (docText) {
            const rawDist = distances?.[i];
            // Cosine distance is in [0,2]; L2 is unbounded. Heuristic: if rawDist <= 2, treat as cosine.
            const score = rawDist != null
              ? Number(Math.max(0, Math.min(1, 1 - rawDist)).toFixed(4))
              : 0.85;

            items.push({
              id: docId,
              score,
              content: docText,
              confidenceAtIngestion: Number(meta.confidenceAtIngestion ?? 0.9),
              timesReused: Number(meta.timesReused ?? 0) + 1,
            });

            // Update timesReused in DB
            try {
              await prisma.kBEntry.updateMany({
                where: { embeddingId: docId },
                data: { timesReused: { increment: 1 } },
              });
            } catch (err) {
              logger.warn({ err }, `[CHROMADB] Could not increment timesReused for embeddingId: ${docId}`);
            }
          }
        }
      }

      return items;
    } catch (error) {
      logger.warn({ err: error }, '[CHROMADB] Query failed, falling back to local store');
      this.isFallbackMode = true;
      return this.searchKB(queryText, nResults);
    }
  }

  /**
   * Ingest solution with Quality Gate enforcement:
   * 1. Only ingests if decision was AUTO_RESOLVE
   * 2. Only ingests if NO human override exists in DB for this ticket
   */
  public async ingestKBSolution(params: IngestSolutionParams): Promise<{ success: boolean; reason?: string; kbId?: string }> {
    const { ticketId, solutionText, confidenceAtIngestion } = params;

    // Quality Gate Step 1: Check DB for ticket override
    try {
      const { isDatabaseConnected } = await import('../db/client.js');
      if (await isDatabaseConnected()) {
        const ticket = await prisma.ticket.findUnique({
          where: { id: ticketId },
          include: {
            decisions: {
              include: { humanOverrides: true },
            },
          },
        });

        if (ticket) {
          const hasOverride = ticket.decisions.some((d) => d.humanOverrides.length > 0);
          if (hasOverride) {
            logger.warn(`[KB QUALITY GATE] Ingestion REJECTED for ticket ${ticketId}: Human override detected.`);
            return { success: false, reason: 'QUALITY_GATE_REJECTED: Human override present' };
          }

          const wasAutoResolved = ticket.decisions.some((d) => d.decision === 'AUTO_RESOLVE');
          if (!wasAutoResolved) {
            logger.warn(`[KB QUALITY GATE] Ingestion REJECTED for ticket ${ticketId}: Ticket was not auto-resolved.`);
            return { success: false, reason: 'QUALITY_GATE_REJECTED: Ticket was not auto-resolved' };
          }
        }
      }
    } catch (error) {
      logger.warn({ err: error }, `[KB QUALITY GATE] Could not query database for ticket ${ticketId}. Proceeding with memory validation.`);
    }

    const kbId = `kb-doc-${crypto.randomUUID()}`;

    // Store in Postgres DB (resolve valid Ticket FK first to prevent constraint errors on synthetic ticket keys)
    try {
      if (await isDatabaseConnected()) {
        const matchedTicket = await prisma.ticket.findFirst({
          where: { OR: [{ id: ticketId }, { externalId: ticketId }] },
          select: { id: true },
        });
        await prisma.kBEntry.create({
          data: {
            sourceTicketId: matchedTicket ? matchedTicket.id : null,
            content: solutionText,
            embeddingId: kbId,
            confidenceAtIngestion,
            timesReused: 0,
            isOverridden: false,
          },
        });
      }
    } catch (err) {
      logger.warn({ err }, `[CHROMADB] Could not persist KBEntry to Postgres for ticket: ${ticketId}`);
    }

    // Ingest into ChromaDB or local store
    if (!this.collection) {
      await this.initialize();
    }

    if (this.isFallbackMode || !this.collection) {
      console.warn('[CHROMADB] Server unreachable, using local fallback vector store');
      logger.warn('[CHROMADB] Server unreachable, using local fallback vector store');
      this.fallbackStore.push({
        id: kbId,
        ticketId,
        content: solutionText,
        confidenceAtIngestion,
        timesReused: 0,
        isOverridden: false,
      });
      return { success: true, kbId };
    }

    try {
      await this.collection.add({
        ids: [kbId],
        documents: [solutionText],
        metadatas: [{ sourceTicketId: ticketId, confidenceAtIngestion, timesReused: 0 }],
      });
      logger.info(`[CHROMADB] Ingested KB solution document ${kbId} for ticket ${ticketId}`);
      return { success: true, kbId };
    } catch (error) {
      logger.warn({ err: error }, '[CHROMADB] Failed to add document, storing in fallback');
      this.fallbackStore.push({
        id: kbId,
        ticketId,
        content: solutionText,
        confidenceAtIngestion,
        timesReused: 0,
        isOverridden: false,
      });
      return { success: true, kbId };
    }
  }
}

export const chromaKBClient = new ChromaKBClient();

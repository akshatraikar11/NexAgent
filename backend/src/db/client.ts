import { PrismaClient, Prisma } from '@prisma/client';
import { logger } from '../utils/logger.js';

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

const SAFE_ORG_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export const prisma =
  globalThis.prismaGlobal ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });

/**
 * Runs `fn` inside a Postgres transaction scoped to `orgId` via `SET LOCAL "app.org_id"`.
 * Prevents tenant state leakage across pooled connections and enforces strict orgId validation.
 */
export async function withOrgContext<T>(
  orgId: string | null | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options: { strictEmpty?: boolean } = {}
): Promise<T> {
  if (orgId) {
    if (!SAFE_ORG_ID_REGEX.test(orgId)) {
      throw new Error(`Invalid orgId for RLS session context: ${orgId}`);
    }
    return prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL "app.org_id" = '${orgId}'`);
      return fn(tx);
    });
  }

  if (options.strictEmpty) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL "app.org_id" = ''`);
      return fn(tx);
    });
  }

  return fn(prisma);
}

if (process.env.NODE_ENV !== 'production') {
  globalThis.prismaGlobal = prisma;
}

// TTL cache for DB reachability so transient disconnects and late startups recover automatically
const DB_OK_TTL_MS = 10_000;
const DB_DOWN_TTL_MS = 5_000;
let dbCache: { value: boolean; checkedAt: number } | null = null;

export async function isDatabaseConnected(): Promise<boolean> {
  const now = Date.now();
  if (dbCache !== null) {
    const ttl = dbCache.value ? DB_OK_TTL_MS : DB_DOWN_TTL_MS;
    if (now - dbCache.checkedAt < ttl) {
      return dbCache.value;
    }
  }

  try {
    // Quick probe with a 500ms timeout
    const probePromise = prisma.$queryRaw`SELECT 1`;
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('DB probe timeout')), 500)
    );

    await Promise.race([probePromise, timeoutPromise]);
    const wasDown = dbCache?.value === false || dbCache === null;
    dbCache = { value: true, checkedAt: Date.now() };
    if (wasDown) {
      logger.info('[DATABASE] Postgres connection verified successfully.');
    }
    return true;
  } catch (error) {
    const wasUp = dbCache?.value !== false;
    dbCache = { value: false, checkedAt: Date.now() };
    if (wasUp) {
      logger.warn('[DATABASE] Postgres server unreachable — running in memory/mock persistence mode.');
    }
    return false;
  }
}

// Reset DB availability state for testing
export function resetDbState(): void {
  dbCache = null;
}

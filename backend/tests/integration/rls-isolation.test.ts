import { describe, it, expect, afterAll } from 'vitest';
import { prisma, isDatabaseConnected, withOrgContext } from '../../src/db/client.js';

/**
 * Proves Postgres RLS actually blocks cross-org raw queries.
 *
 * PRODUCTION NOTE: For RLS to block the table owner, the app must connect
 * as a non-owner role (e.g. nexagent_app) and the owner must run:
 *   ALTER TABLE "Category" FORCE ROW LEVEL SECURITY;
 * In development the app user IS the owner, so this test verifies policy
 * correctness by temporarily enabling FORCE RLS for the duration of the test.
 */
describe('Postgres RLS — raw cross-org query isolation', () => {
  const orgAId = '00000000-0000-0000-0000-aaaaaaaaaaaa';
  const orgBId = '00000000-0000-0000-0000-bbbbbbbbbbbb';
  const catAId = '00000000-0000-0000-0000-cccccccccccc';

  afterAll(async () => {
    if (!(await isDatabaseConnected())) return;
    // Always disable FORCE RLS so other tests are unaffected
    await prisma.$executeRawUnsafe(`ALTER TABLE "Category" NO FORCE ROW LEVEL SECURITY`).catch(() => {});
    await prisma.category.deleteMany({ where: { id: catAId } }).catch(() => {});
    await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } }).catch(() => {});
  });

  it('a raw SELECT under org B context cannot see org A rows via RLS', async () => {
    if (!(await isDatabaseConnected())) return;

    await prisma.organization.upsert({ where: { id: orgAId }, create: { id: orgAId, slug: `rls-a-${Date.now()}`, name: 'RLS Org A' }, update: {} });
    await prisma.organization.upsert({ where: { id: orgBId }, create: { id: orgBId, slug: `rls-b-${Date.now()}`, name: 'RLS Org B' }, update: {} });

    // Temporarily enable FORCE RLS so owner is also subject to policies
    await prisma.$executeRawUnsafe(`ALTER TABLE "Category" FORCE ROW LEVEL SECURITY`);

    // Seed org A row
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL "app.org_id" = '${orgAId}'`);
      await tx.$executeRaw`
        INSERT INTO "Category" (id, name, description, "orgId", "totalDecisions", "overrideCount", "createdAt", "updatedAt")
        VALUES (${catAId}, 'RLS-Test-Cat', 'rls test', ${orgAId}, 0, 0, NOW(), NOW())
        ON CONFLICT (id) DO NOTHING
      `;
    });

    // Org A can see its own row
    const visibleToA = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL "app.org_id" = '${orgAId}'`);
      return tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Category" WHERE id = ${catAId}`;
    });
    expect(visibleToA.length).toBe(1);

    // Org B cannot see org A's row — RLS blocks it
    const visibleToB = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL "app.org_id" = '${orgBId}'`);
      return tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Category" WHERE id = ${catAId}`;
    });
    expect(visibleToB.length).toBe(0);

    // Restore: disable FORCE RLS so other tests are unaffected
    await prisma.$executeRawUnsafe(`ALTER TABLE "Category" NO FORCE ROW LEVEL SECURITY`);
  });

  it('withOrgContext scopes Prisma transactions by app.org_id, blocks strictEmpty leaks, and rejects malformed orgIds', async () => {
    if (!(await isDatabaseConnected())) return;

    await expect(withOrgContext("org'; DROP TABLE users;--", async () => [])).rejects.toThrow(/Invalid orgId/i);

    await prisma.organization.upsert({ where: { id: orgAId }, create: { id: orgAId, slug: `rls-a-${Date.now()}`, name: 'RLS Org A' }, update: {} });
    await prisma.organization.upsert({ where: { id: orgBId }, create: { id: orgBId, slug: `rls-b-${Date.now()}`, name: 'RLS Org B' }, update: {} });

    await prisma.$executeRawUnsafe(`ALTER TABLE "Category" FORCE ROW LEVEL SECURITY`);
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL "app.org_id" = '${orgAId}'`);
        await tx.$executeRaw`
          INSERT INTO "Category" (id, name, description, "orgId", "totalDecisions", "overrideCount", "createdAt", "updatedAt")
          VALUES (${catAId}, 'RLS-Test-Cat', 'rls test', ${orgAId}, 0, 0, NOW(), NOW())
          ON CONFLICT (id) DO NOTHING
        `;
      });

      const scopedA = await withOrgContext(orgAId, (tx) =>
        tx.category.findMany({ where: { id: catAId } })
      );
      expect(scopedA.length).toBe(1);

      const scopedB = await withOrgContext(orgBId, (tx) =>
        tx.category.findMany({ where: { id: catAId } })
      );
      expect(scopedB.length).toBe(0);

      const scopedEmpty = await withOrgContext(
        null,
        (tx) => tx.category.findMany({ where: { id: catAId } }),
        { strictEmpty: true }
      );
      expect(scopedEmpty.length).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "Category" NO FORCE ROW LEVEL SECURITY`);
    }
  });
});

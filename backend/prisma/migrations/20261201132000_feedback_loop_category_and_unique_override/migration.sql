-- Phase 3 Migration: Add Decision.categoryId, deduplicate & enforce unique HumanOverride.decisionId,
-- and backfill Category.totalDecisions from existing decisions and overrides.
--
-- Rollback notes (manual reverse order if reverting this migration):
--   DROP INDEX IF EXISTS "HumanOverride_decisionId_key";
--   ALTER TABLE "Decision" DROP CONSTRAINT IF EXISTS "Decision_categoryId_fkey";
--   DROP INDEX IF EXISTS "Decision_categoryId_idx";
--   ALTER TABLE "Decision" DROP COLUMN IF EXISTS "categoryId";

-- 1. Add nullable categoryId column + index + foreign key on Decision
ALTER TABLE "Decision" ADD COLUMN "categoryId" TEXT;
CREATE INDEX "Decision_categoryId_idx" ON "Decision"("categoryId");
ALTER TABLE "Decision"
  ADD CONSTRAINT "Decision_categoryId_fkey"
  FOREIGN KEY ("categoryId") REFERENCES "Category"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- 2. Backfill Decision.categoryId from linked Ticket rows
UPDATE "Decision" d
SET "categoryId" = t."categoryId"
FROM "Ticket" t
WHERE d."ticketId" = t."id" AND d."categoryId" IS NULL;

-- 3. Deduplicate any multiple HumanOverride rows for the same decisionId before adding UNIQUE index
DELETE FROM "HumanOverride" h
USING (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "decisionId" ORDER BY "overriddenAt" ASC, "id" ASC) AS rn
  FROM "HumanOverride"
) dup
WHERE h."id" = dup."id" AND dup.rn > 1;

-- 4. Enforce one HumanOverride per Decision
CREATE UNIQUE INDEX "HumanOverride_decisionId_key" ON "HumanOverride"("decisionId");

-- 5. Backfill Category.totalDecisions = GREATEST(totalDecisions, overrideCount, count of decisions via Ticket/categoryId)
UPDATE "Category" c
SET "totalDecisions" = GREATEST(
  c."totalDecisions",
  c."overrideCount",
  COALESCE((
    SELECT COUNT(*)::int
    FROM "Decision" d
    LEFT JOIN "Ticket" t ON d."ticketId" = t."id"
    WHERE d."categoryId" = c."id" OR t."categoryId" = c."id"
  ), 0)
);

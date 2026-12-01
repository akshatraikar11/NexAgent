-- Phase 4 Migration: Align Settings default weights with fitted logistic-regression weights
-- (w1=0.2562, w2=0.2260, w3=0.1677, w4=0.3502) and add Settings.version counter for policy auditing.
--
-- Rollback notes:
--   ALTER TABLE "Settings" ALTER COLUMN "weights" SET DEFAULT '{"w1":0.35,"w2":0.25,"w3":0.20,"w4":0.20}';
--   ALTER TABLE "Settings" DROP COLUMN IF EXISTS "version";

ALTER TABLE "Settings" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Settings"
  ALTER COLUMN "weights" SET DEFAULT '{"w1":0.2562,"w2":0.2260,"w3":0.1677,"w4":0.3502}';

-- Upgrade existing untouched singleton row if it still carries old bootstrap placeholder weights
UPDATE "Settings"
SET "weights" = '{"w1":0.2562,"w2":0.2260,"w3":0.1677,"w4":0.3502}'::jsonb
WHERE "id" = 'singleton'
  AND ("weights"->>'w1')::double precision = 0.35
  AND ("weights"->>'w2')::double precision = 0.25
  AND ("weights"->>'w3')::double precision = 0.20
  AND ("weights"->>'w4')::double precision = 0.20;

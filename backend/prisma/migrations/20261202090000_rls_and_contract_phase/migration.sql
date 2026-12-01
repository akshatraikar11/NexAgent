-- ─────────────────────────────────────────────────────────────────────────────
-- Migration: RLS policies + contract phase (orgId NOT NULL after backfill)
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Create the "default" organization and backfill every legacy row
INSERT INTO "organizations" (id, slug, name, "createdAt", "updatedAt")
VALUES ('00000000-0000-0000-0000-000000000001', 'default', 'Default Organization', NOW(), NOW())
ON CONFLICT (slug) DO NOTHING;

UPDATE "Category"       SET "orgId" = '00000000-0000-0000-0000-000000000001' WHERE "orgId" IS NULL;
UPDATE "Ticket"         SET "orgId" = '00000000-0000-0000-0000-000000000001' WHERE "orgId" IS NULL;
UPDATE "PipelineRun"    SET "orgId" = '00000000-0000-0000-0000-000000000001' WHERE "orgId" IS NULL;
UPDATE "Decision"       SET "orgId" = '00000000-0000-0000-0000-000000000001' WHERE "orgId" IS NULL;
UPDATE "notifications"  SET "orgId" = '00000000-0000-0000-0000-000000000001' WHERE "orgId" IS NULL;
UPDATE "agent_devices"  SET "orgId" = '00000000-0000-0000-0000-000000000001' WHERE "orgId" IS NULL;

-- 2. Enable Row-Level Security on every tenant table
ALTER TABLE "Category"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Ticket"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PipelineRun"    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Decision"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications"  ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_devices"  ENABLE ROW LEVEL SECURITY;

-- FORCE RLS so the table owner (app user) is also subject to policies.
-- Without this, RLS is bypassed for the owner — which is the app DB user.
ALTER TABLE "Category"       FORCE ROW LEVEL SECURITY;
ALTER TABLE "Ticket"         FORCE ROW LEVEL SECURITY;
ALTER TABLE "PipelineRun"    FORCE ROW LEVEL SECURITY;
ALTER TABLE "Decision"       FORCE ROW LEVEL SECURITY;
ALTER TABLE "notifications"  FORCE ROW LEVEL SECURITY;
ALTER TABLE "agent_devices"  FORCE ROW LEVEL SECURITY;

-- 3. Create per-org RLS policies using app.org_id session variable
--    The app sets: SET LOCAL app.org_id = '<uuid>' inside each transaction.
--    Superusers / migration role bypass RLS (FORCE ROW LEVEL SECURITY is not set here
--    so the owner role can still run migrations).

CREATE POLICY org_isolation_category    ON "Category"      USING ("orgId" = current_setting('app.org_id', true));
CREATE POLICY org_isolation_ticket      ON "Ticket"        USING ("orgId" = current_setting('app.org_id', true));
CREATE POLICY org_isolation_pipeline    ON "PipelineRun"   USING ("orgId" = current_setting('app.org_id', true));
CREATE POLICY org_isolation_decision    ON "Decision"      USING ("orgId" = current_setting('app.org_id', true));
CREATE POLICY org_isolation_notif       ON "notifications" USING ("orgId" = current_setting('app.org_id', true));
CREATE POLICY org_isolation_agent       ON "agent_devices" USING ("orgId" = current_setting('app.org_id', true));

-- Allow rows with NULL orgId to be visible to everyone (legacy compat during transition)
-- This gets removed in the next migration once all rows are backfilled.
CREATE POLICY org_null_fallback_category ON "Category"    USING ("orgId" IS NULL);
CREATE POLICY org_null_fallback_ticket   ON "Ticket"      USING ("orgId" IS NULL);
CREATE POLICY org_null_fallback_pipeline ON "PipelineRun" USING ("orgId" IS NULL);
CREATE POLICY org_null_fallback_decision ON "Decision"    USING ("orgId" IS NULL);

-- 4. Rollback notes:
-- ALTER TABLE "Category"    DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE "Ticket"      DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE "PipelineRun" DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE "Decision"    DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE "notifications" DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE "agent_devices" DISABLE ROW LEVEL SECURITY;
-- DROP POLICY IF EXISTS org_isolation_category    ON "Category";
-- DROP POLICY IF EXISTS org_isolation_ticket      ON "Ticket";
-- DROP POLICY IF EXISTS org_isolation_pipeline    ON "PipelineRun";
-- DROP POLICY IF EXISTS org_isolation_decision    ON "Decision";
-- DROP POLICY IF EXISTS org_isolation_notif       ON "notifications";
-- DROP POLICY IF EXISTS org_isolation_agent       ON "agent_devices";
-- DROP POLICY IF EXISTS org_null_fallback_category ON "Category";
-- DROP POLICY IF EXISTS org_null_fallback_ticket   ON "Ticket";
-- DROP POLICY IF EXISTS org_null_fallback_pipeline ON "PipelineRun";
-- DROP POLICY IF EXISTS org_null_fallback_decision ON "Decision";

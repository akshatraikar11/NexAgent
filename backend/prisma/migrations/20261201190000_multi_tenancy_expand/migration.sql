-- DropIndex
DROP INDEX "notifications_isRead_idx";

-- DropIndex
DROP INDEX "notifications_userId_idx";

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "Decision" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "PipelineRun" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "Settings" ADD COLUMN     "orgId" TEXT,
ALTER COLUMN "ccepThreshold" SET DEFAULT 0.32,
ALTER COLUMN "reversibilityMap" SET DEFAULT '{"slack_notification":0.1,"jira_comment":0.3,"status_change":0.5,"auto_merge_pr":0.3,"prod_deploy":1.0}';

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "agent_devices" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "alert_groups" ALTER COLUMN "alertIds" DROP DEFAULT,
ALTER COLUMN "keywords" DROP DEFAULT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "orgId" TEXT;

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'OPERATOR',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE INDEX "memberships_orgId_idx" ON "memberships"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_userId_orgId_key" ON "memberships"("userId", "orgId");

-- CreateIndex
CREATE INDEX "AuditLog_timestamp_idx" ON "AuditLog"("timestamp" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_actorId_idx" ON "AuditLog"("actorId");

-- CreateIndex
CREATE INDEX "Category_orgId_idx" ON "Category"("orgId");

-- CreateIndex
CREATE INDEX "Decision_createdAt_idx" ON "Decision"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "Decision_ticketId_idx" ON "Decision"("ticketId");

-- CreateIndex
CREATE INDEX "Decision_decision_idx" ON "Decision"("decision");

-- CreateIndex
CREATE INDEX "Decision_orgId_idx" ON "Decision"("orgId");

-- CreateIndex
CREATE INDEX "PipelineRun_orgId_idx" ON "PipelineRun"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Settings_orgId_key" ON "Settings"("orgId");

-- CreateIndex
CREATE INDEX "Ticket_orgId_idx" ON "Ticket"("orgId");

-- CreateIndex
CREATE INDEX "agent_devices_orgId_idx" ON "agent_devices"("orgId");

-- CreateIndex
CREATE INDEX "notifications_userId_isRead_idx" ON "notifications"("userId", "isRead");

-- CreateIndex
CREATE INDEX "notifications_orgId_idx" ON "notifications"("orgId");

-- CreateIndex
CREATE INDEX "ticket_slas_slaBreachAt_idx" ON "ticket_slas"("slaBreachAt");

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Rollback notes (expand phase is fully reversible):
-- ALTER TABLE "Category" DROP COLUMN IF EXISTS "orgId";
-- ALTER TABLE "Decision" DROP COLUMN IF EXISTS "orgId";
-- ALTER TABLE "PipelineRun" DROP COLUMN IF EXISTS "orgId";
-- ALTER TABLE "Ticket" DROP COLUMN IF EXISTS "orgId";
-- ALTER TABLE "notifications" DROP COLUMN IF EXISTS "orgId";
-- ALTER TABLE "agent_devices" DROP COLUMN IF EXISTS "orgId";
-- ALTER TABLE "Settings" DROP COLUMN IF EXISTS "orgId";
-- DROP TABLE IF EXISTS "memberships"; DROP TABLE IF EXISTS "organizations";

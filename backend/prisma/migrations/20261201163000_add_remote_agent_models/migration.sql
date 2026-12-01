-- Phase 9: Outbound-only Remote Remediation Agent (AgentDevice, AgentTask, AgentEnrollment)

-- CreateEnum
CREATE TYPE "AgentTaskStatus" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "agent_devices" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3),
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tasks" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" "AgentTaskStatus" NOT NULL DEFAULT 'PENDING',
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_enrollments" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_devices_tokenHash_key" ON "agent_devices"("tokenHash");

-- CreateIndex
CREATE INDEX "agent_tasks_deviceId_status_idx" ON "agent_tasks"("deviceId", "status");

-- CreateIndex
CREATE INDEX "agent_tasks_expiresAt_idx" ON "agent_tasks"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "agent_enrollments_codeHash_key" ON "agent_enrollments"("codeHash");

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "agent_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Rollback notes:
-- DROP TABLE IF EXISTS "agent_tasks";
-- DROP TABLE IF EXISTS "agent_devices";
-- DROP TABLE IF EXISTS "agent_enrollments";
-- DROP TYPE IF EXISTS "AgentTaskStatus";

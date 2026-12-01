-- Phase 5 Migration: Per-user read receipts for broadcast notifications (userId IS NULL).
--
-- Rollback notes:
--   DROP TABLE IF EXISTS "notification_receipts" CASCADE;

CREATE TABLE "notification_receipts" (
    "id" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "notification_receipts_notificationId_userId_key" ON "notification_receipts"("notificationId", "userId");
CREATE INDEX "notification_receipts_userId_idx" ON "notification_receipts"("userId");

ALTER TABLE "notification_receipts"
  ADD CONSTRAINT "notification_receipts_notificationId_fkey"
  FOREIGN KEY ("notificationId") REFERENCES "notifications"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DraftStatus" ADD VALUE 'sending';
ALTER TYPE "DraftStatus" ADD VALUE 'failed';

-- AlterTable
ALTER TABLE "email_drafts" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "enrollment_id" TEXT,
ADD COLUMN     "last_error" TEXT,
ADD COLUMN     "message_id" TEXT,
ADD COLUMN     "schedule_mode" TEXT NOT NULL DEFAULT 'slot',
ADD COLUMN     "step_no" INTEGER;

-- AlterTable
ALTER TABLE "enrollments" ADD COLUMN     "enrolled_by" TEXT,
ADD COLUMN     "mailbox_id" TEXT,
ADD COLUMN     "stop_reason" TEXT,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "mailboxes" ADD COLUMN     "imap_last_uid" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "imap_synced_at" TIMESTAMP(3),
ADD COLUMN     "last_checked_at" TIMESTAMP(3),
ADD COLUMN     "last_error" TEXT,
ADD COLUMN     "max_gap_minutes" INTEGER NOT NULL DEFAULT 9,
ADD COLUMN     "min_gap_minutes" INTEGER NOT NULL DEFAULT 4,
ADD COLUMN     "paused" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "send_days" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'Europe/London',
ADD COLUMN     "warmup_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "warmup_increment" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "warmup_start_cap" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "warmup_started_at" TIMESTAMP(3),
ADD COLUMN     "window_end" TEXT NOT NULL DEFAULT '18:00',
ADD COLUMN     "window_start" TEXT NOT NULL DEFAULT '08:00';

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "classified_by" TEXT,
ADD COLUMN     "from_address" TEXT,
ADD COLUMN     "imap_uid" INTEGER,
ADD COLUMN     "in_reply_to" TEXT,
ADD COLUMN     "is_bounce" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "read_at" TIMESTAMP(3),
ADD COLUMN     "to_address" TEXT;

-- AlterTable
ALTER TABLE "sequence_steps" ADD COLUMN     "mode" "EditorMode" NOT NULL DEFAULT 'plain',
ADD COLUMN     "send_time" TEXT,
ADD COLUMN     "threaded" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "sequences" ADD COLUMN     "deleted_at" TIMESTAMP(3),
ADD COLUMN     "description" TEXT,
ADD COLUMN     "draft_lead_hours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "mailbox_id" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'active',
ADD COLUMN     "stop_on_reply" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "email_drafts_status_scheduled_at_idx" ON "email_drafts"("status", "scheduled_at");

-- CreateIndex
CREATE INDEX "email_drafts_mailbox_id_scheduled_at_idx" ON "email_drafts"("mailbox_id", "scheduled_at");

-- CreateIndex
CREATE INDEX "enrollments_status_next_send_at_idx" ON "enrollments"("status", "next_send_at");

-- CreateIndex
CREATE INDEX "messages_thread_id_idx" ON "messages"("thread_id");

-- CreateIndex
CREATE INDEX "messages_direction_created_at_idx" ON "messages"("direction", "created_at");

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_mailbox_id_fkey" FOREIGN KEY ("mailbox_id") REFERENCES "mailboxes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_drafts" ADD CONSTRAINT "email_drafts_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id") ON DELETE SET NULL ON UPDATE CASCADE;


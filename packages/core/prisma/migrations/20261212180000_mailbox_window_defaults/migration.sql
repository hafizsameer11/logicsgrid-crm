-- Mailboxes may send around the clock by default; the recipient's business hours decide when cold email lands.
ALTER TABLE "mailboxes" ALTER COLUMN "window_start" SET DEFAULT '00:00';
ALTER TABLE "mailboxes" ALTER COLUMN "window_end" SET DEFAULT '23:59';
ALTER TABLE "mailboxes" ALTER COLUMN "send_days" SET DEFAULT ARRAY[1, 2, 3, 4, 5, 6, 7]::INTEGER[];

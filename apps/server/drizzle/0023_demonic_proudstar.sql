CREATE TABLE `operational_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
-- Added by hand, not generated: the operational state an earlier version kept in `settings`
-- moves to its own table with its values and times, and leaves `settings`, so that an
-- upgrade keeps the queue held if it was, the retention policy's last run, the audit
-- export's progress and last check, and the days expiry notices were sent.
INSERT OR REPLACE INTO `operational_state` (`key`, `value`, `updated_at`)
SELECT `key`, `value`, `updated_at` FROM `settings`
WHERE `key` IN ('queue-paused', 'retention/last-run', 'audit/export-state', 'audit/verification') OR `key` LIKE 'expiry-notice/%';
--> statement-breakpoint
DELETE FROM `settings`
WHERE `key` IN ('queue-paused', 'retention/last-run', 'audit/export-state', 'audit/verification') OR `key` LIKE 'expiry-notice/%';

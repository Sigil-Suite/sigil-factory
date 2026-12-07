CREATE TABLE `warm_ups` (
	`id` text PRIMARY KEY NOT NULL,
	`project` text NOT NULL,
	`repo` text NOT NULL,
	`key` text NOT NULL,
	`commit` text NOT NULL,
	`status` text NOT NULL,
	`queued_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`error` text,
	`output_tail` text,
	`refused_hosts` text
);
--> statement-breakpoint
CREATE INDEX `warm_ups_repo_idx` ON `warm_ups` (`project`,`repo`,`queued_at`);--> statement-breakpoint
CREATE INDEX `warm_ups_status_idx` ON `warm_ups` (`status`);
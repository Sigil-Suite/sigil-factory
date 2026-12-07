CREATE TABLE `reference_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	`ran_by` text NOT NULL,
	`project` text NOT NULL,
	`repo` text NOT NULL,
	`passed` integer NOT NULL,
	`report_sha256` text NOT NULL,
	`versions` text NOT NULL,
	`report` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `reference_runs_finished_idx` ON `reference_runs` (`finished_at`);
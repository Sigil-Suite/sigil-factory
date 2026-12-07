CREATE TABLE `feature_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`project` text NOT NULL,
	`story_id` integer NOT NULL,
	`job_id` text NOT NULL,
	`description` text,
	`acceptance_criteria` text,
	`rev` integer NOT NULL,
	`proposed_at` integer NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`decided_at` integer,
	`applied_rev` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feature_proposals_story_idx` ON `feature_proposals` (`run_id`,`story_id`);--> statement-breakpoint
CREATE INDEX `feature_proposals_status_idx` ON `feature_proposals` (`run_id`,`status`);--> statement-breakpoint
ALTER TABLE `feature_runs` ADD `phase_jobs` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `feature_run_id` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `feature_run_reported_at` integer;--> statement-breakpoint
CREATE INDEX `jobs_feature_run_idx` ON `jobs` (`feature_run_id`);
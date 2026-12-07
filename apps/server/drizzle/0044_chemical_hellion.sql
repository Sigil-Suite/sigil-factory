CREATE TABLE `feature_run_stories` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`project` text NOT NULL,
	`story_id` integer NOT NULL,
	`position` integer NOT NULL,
	`step` text NOT NULL,
	`job_id` text,
	`rounds` integer DEFAULT 0 NOT NULL,
	`plan` text,
	`plan_model` text,
	`pull_request_id` integer,
	`reviewed_commit` text,
	`verification` text,
	`criteria_met` integer,
	`high_findings` integer DEFAULT 0 NOT NULL,
	`lower_findings` text DEFAULT '[]' NOT NULL,
	`stuck` text,
	`merged_at` integer,
	`merged_commit` text,
	`resolved_state` text,
	`started_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feature_run_stories_story_idx` ON `feature_run_stories` (`run_id`,`story_id`);--> statement-breakpoint
CREATE INDEX `feature_run_stories_job_idx` ON `feature_run_stories` (`job_id`);
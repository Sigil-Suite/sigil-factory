CREATE TABLE `feature_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`project` text NOT NULL,
	`feature_id` integer NOT NULL,
	`feature_title` text NOT NULL,
	`repo` text NOT NULL,
	`phase` text NOT NULL,
	`state` text NOT NULL,
	`started_by` text NOT NULL,
	`phase_started_by` text NOT NULL,
	`phase_started_at` integer NOT NULL,
	`children` text NOT NULL,
	`children_read_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feature_runs_feature_idx` ON `feature_runs` (`project`,`feature_id`);
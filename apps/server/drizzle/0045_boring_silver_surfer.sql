ALTER TABLE `feature_run_stories` ADD `retries` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `feature_run_stories` ADD `plan_rejection` text;--> statement-breakpoint
ALTER TABLE `feature_runs` ADD `parked` text DEFAULT '[]' NOT NULL;
ALTER TABLE `feature_runs` ADD `triaged_bugs` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `feature_runs` ADD `appended_stories` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `feature_runs` ADD `plan_withdrawn_at` integer;
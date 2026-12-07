ALTER TABLE `feature_runs` ADD `branch` text;--> statement-breakpoint
ALTER TABLE `feature_runs` ADD `branch_seen_at` integer;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `target_branch`;
ALTER TABLE `feature_runs` ADD `pull_request_id` integer;--> statement-breakpoint
ALTER TABLE `feature_runs` ADD `pull_request_url` text;--> statement-breakpoint
ALTER TABLE `feature_runs` ADD `resolved_state` text;
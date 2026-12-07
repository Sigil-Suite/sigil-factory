CREATE TABLE `reference_run_items` (
	`run_id` text NOT NULL,
	`project` text NOT NULL,
	`repo` text NOT NULL,
	`work_item_id` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`run_id`, `project`, `work_item_id`)
);
--> statement-breakpoint
CREATE INDEX `reference_run_items_work_item_idx` ON `reference_run_items` (`project`,`work_item_id`);--> statement-breakpoint
ALTER TABLE `jobs` ADD `reference_run_id` text;--> statement-breakpoint
CREATE INDEX `jobs_reference_run_idx` ON `jobs` (`reference_run_id`);
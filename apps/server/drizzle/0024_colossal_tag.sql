CREATE TABLE `job_texts` (
	`sha256` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `jobs` ADD `instructions_sha256` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `task_sha256` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `settings` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `result_comment` text;--> statement-breakpoint
CREATE INDEX `jobs_instructions_idx` ON `jobs` (`instructions_sha256`);--> statement-breakpoint
CREATE INDEX `jobs_task_idx` ON `jobs` (`task_sha256`);
CREATE TABLE `factory_pushes` (
	`project` text NOT NULL,
	`repo` text NOT NULL,
	`branch` text NOT NULL,
	`job_id` text NOT NULL,
	`first_pushed_at` integer NOT NULL,
	`last_pushed_at` integer NOT NULL,
	PRIMARY KEY(`project`, `repo`, `branch`)
);
--> statement-breakpoint
ALTER TABLE `jobs` ADD `interruptions` integer DEFAULT 0 NOT NULL;
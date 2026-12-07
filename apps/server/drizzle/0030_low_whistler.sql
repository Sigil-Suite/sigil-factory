CREATE TABLE `slack_channels` (
	`project` text DEFAULT '' NOT NULL,
	`repo` text DEFAULT '' NOT NULL,
	`channel_id` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project`, `repo`)
);
--> statement-breakpoint
CREATE TABLE `slack_messages` (
	`channel_id` text NOT NULL,
	`ts` text NOT NULL,
	`thread_ts` text NOT NULL,
	`project` text NOT NULL,
	`work_item_id` integer NOT NULL,
	`job_id` text,
	`event` text NOT NULL,
	`posted_at` integer NOT NULL,
	PRIMARY KEY(`channel_id`, `ts`)
);
--> statement-breakpoint
CREATE INDEX `slack_messages_job_idx` ON `slack_messages` (`job_id`);--> statement-breakpoint
CREATE INDEX `slack_messages_thread_idx` ON `slack_messages` (`channel_id`,`thread_ts`);--> statement-breakpoint
CREATE TABLE `slack_threads` (
	`project` text NOT NULL,
	`work_item_id` integer NOT NULL,
	`channel_id` text NOT NULL,
	`thread_ts` text NOT NULL,
	`started_at` integer NOT NULL,
	`last_posted_at` integer NOT NULL,
	PRIMARY KEY(`project`, `work_item_id`, `channel_id`)
);

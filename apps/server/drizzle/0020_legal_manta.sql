CREATE TABLE `factory_pull_requests` (
	`project` text NOT NULL,
	`repo` text NOT NULL,
	`pull_request_id` integer NOT NULL,
	`work_item_id` integer NOT NULL,
	`branch` text NOT NULL,
	`opened_at` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`checked_at` integer,
	`failures` integer DEFAULT 0 NOT NULL,
	`settled_at` integer,
	`votes` text,
	PRIMARY KEY(`project`, `repo`, `pull_request_id`)
);
--> statement-breakpoint
CREATE INDEX `factory_pull_requests_settled_idx` ON `factory_pull_requests` (`settled_at`);--> statement-breakpoint
CREATE INDEX `factory_pull_requests_work_item_idx` ON `factory_pull_requests` (`project`,`work_item_id`);--> statement-breakpoint
-- Added by hand, not generated: pull requests opened by an earlier version are still the
-- factory's. Every pull request a job on record opened or worked on gets a row. Its votes
-- stay NULL, so a vote cast before this version is never acted on.
INSERT OR IGNORE INTO `factory_pull_requests` (`project`, `repo`, `pull_request_id`, `work_item_id`, `branch`, `opened_at`, `status`, `failures`)
SELECT `project`, `repo`, `pull_request_id`, min(`work_item_id`), coalesce(max(`branch`), 'factory/wi-' || min(`work_item_id`)), min(coalesce(`finished_at`, `created_at`)), 'active', 0
FROM `jobs`
WHERE `pull_request_id` IS NOT NULL
GROUP BY `project`, `repo`, `pull_request_id`;
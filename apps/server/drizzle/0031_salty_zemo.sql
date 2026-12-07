CREATE TABLE `slack_plan_approvals` (
	`project` text NOT NULL,
	`plan_id` integer NOT NULL,
	`approved_rev` integer NOT NULL,
	`rev` integer NOT NULL,
	`work_item_id` integer NOT NULL,
	`job_id` text NOT NULL,
	`slack_team_id` text NOT NULL,
	`slack_user_id` text NOT NULL,
	`slack_user_name` text NOT NULL,
	`email` text NOT NULL,
	`approved_at` integer NOT NULL,
	PRIMARY KEY(`project`, `plan_id`, `approved_rev`)
);
--> statement-breakpoint
ALTER TABLE `slack_messages` ADD `note` text;
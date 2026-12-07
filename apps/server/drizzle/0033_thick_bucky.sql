ALTER TABLE `projects` ADD `ado_id` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `former_names` text;--> statement-breakpoint
CREATE UNIQUE INDEX `projects_ado_id_idx` ON `projects` (`ado_id`);--> statement-breakpoint
ALTER TABLE `repos` ADD `ado_id` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `former_names` text;--> statement-breakpoint
CREATE UNIQUE INDEX `repos_ado_id_idx` ON `repos` (`ado_id`);
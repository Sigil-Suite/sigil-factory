ALTER TABLE `jobs` ADD `waiting_since` integer;--> statement-breakpoint
ALTER TABLE `jobs` ADD `waiting_for` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `waited_ms` integer DEFAULT 0 NOT NULL;
CREATE TABLE `branding_logo` (
	`id` integer PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`bytes` blob NOT NULL,
	`version` text NOT NULL,
	`updated_at` integer NOT NULL
);

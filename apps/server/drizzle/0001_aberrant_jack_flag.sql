CREATE TABLE `credentials` (
	`name` text PRIMARY KEY NOT NULL,
	`sealed_value` text NOT NULL,
	`sealed_data_key` text NOT NULL,
	`master_key_id` text NOT NULL,
	`hint` text DEFAULT '' NOT NULL,
	`expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);

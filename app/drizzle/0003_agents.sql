CREATE TABLE `agents` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`owner` varchar(255) NOT NULL,
	`role` varchar(64) NOT NULL,
	`project_id` bigint unsigned,
	`session_id` varchar(255),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`archived_at` timestamp,
	CONSTRAINT `agents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `requests` MODIFY COLUMN `kind` enum('start','answer','stop','create_agent') NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `repo` varchar(200);--> statement-breakpoint
ALTER TABLE `recipes` ADD `roles` json;--> statement-breakpoint
CREATE INDEX `agents_owner` ON `agents` (`owner`,`archived_at`);
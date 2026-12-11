CREATE TABLE `events` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`owner` varchar(255) NOT NULL,
	`run_id` varchar(64) NOT NULL,
	`seq` int NOT NULL,
	`type` varchar(32) NOT NULL,
	`data` json NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `events_id` PRIMARY KEY(`id`),
	CONSTRAINT `events_run_seq` UNIQUE(`run_id`,`seq`)
);
--> statement-breakpoint
CREATE TABLE `requests` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`owner` varchar(255) NOT NULL,
	`run_id` varchar(64),
	`kind` enum('start','answer','stop') NOT NULL,
	`data` json NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`applied_at` timestamp,
	`error` varchar(1024),
	CONSTRAINT `requests_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `events_owner` ON `events` (`owner`);--> statement-breakpoint
CREATE INDEX `requests_owner_applied` ON `requests` (`owner`,`applied_at`);
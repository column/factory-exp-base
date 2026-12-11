CREATE TABLE `heartbeats` (
	`owner` varchar(255) NOT NULL,
	`source` enum('tick','watch') NOT NULL,
	`at` timestamp NOT NULL,
	`duration_ms` int NOT NULL,
	`interval_s` int NOT NULL,
	`error` varchar(1024),
	CONSTRAINT `heartbeats_owner_source_pk` PRIMARY KEY(`owner`,`source`)
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`owner` varchar(255) NOT NULL,
	`name` varchar(64) NOT NULL,
	`brief` varchar(1000) NOT NULL,
	`lead_session_id` varchar(255),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`archived_at` timestamp,
	CONSTRAINT `projects_id` PRIMARY KEY(`id`),
	CONSTRAINT `projects_owner_name` UNIQUE(`owner`,`name`)
);
--> statement-breakpoint
CREATE TABLE `recipes` (
	`owner` varchar(255) NOT NULL,
	`data` json NOT NULL,
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `recipes_owner` PRIMARY KEY(`owner`)
);

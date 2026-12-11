CREATE TABLE `note_versions` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`owner` varchar(255) NOT NULL,
	`note_id` bigint unsigned NOT NULL,
	`version` int NOT NULL,
	`action` enum('write','rename','delete') NOT NULL,
	`scope` varchar(32) NOT NULL,
	`name` varchar(200) NOT NULL,
	`format` enum('markdown','json') NOT NULL,
	`body` mediumtext NOT NULL,
	`by` varchar(32) NOT NULL,
	`at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `note_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `note_versions_owner_note_version` UNIQUE(`owner`,`note_id`,`version`)
);
--> statement-breakpoint
CREATE TABLE `notes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`owner` varchar(255) NOT NULL,
	`scope` varchar(32) NOT NULL,
	`name` varchar(200) NOT NULL,
	`format` enum('markdown','json') NOT NULL,
	`body` mediumtext NOT NULL,
	`version` int NOT NULL,
	`updated_by` varchar(32) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `notes_id` PRIMARY KEY(`id`),
	CONSTRAINT `notes_owner_scope_name` UNIQUE(`owner`,`scope`,`name`)
);

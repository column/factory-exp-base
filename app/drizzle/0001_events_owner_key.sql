ALTER TABLE `events` DROP INDEX `events_run_seq`;--> statement-breakpoint
DROP INDEX `events_owner` ON `events`;--> statement-breakpoint
ALTER TABLE `events` ADD CONSTRAINT `events_owner_run_seq` UNIQUE(`owner`,`run_id`,`seq`);
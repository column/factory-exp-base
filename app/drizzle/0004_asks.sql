CREATE TABLE `asks` (
	`owner` varchar(255) NOT NULL,
	`run_id` varchar(64) NOT NULL,
	`wait_seq` int NOT NULL,
	`agent_id` bigint unsigned NOT NULL,
	`asked_at` timestamp NOT NULL DEFAULT (now()),
	`left_at` timestamp,
	`why` varchar(500),
	CONSTRAINT `asks_owner_run_id_wait_seq_pk` PRIMARY KEY(`owner`,`run_id`,`wait_seq`)
);

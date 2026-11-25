-- CreateTable
CREATE TABLE `lab_odoo_sync_queue` (
    `lab_record_id` VARCHAR(191) NOT NULL,
    `lab_code` VARCHAR(191) NOT NULL,
    `action` VARCHAR(16) NOT NULL,
    `enqueued_at` DATETIME(3) NOT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `next_attempt_at` DATETIME(3) NOT NULL,
    `claimed_until` DATETIME(3) NULL,
    `last_error` TEXT NULL,

    INDEX `lab_odoo_sync_queue_next_attempt_at_idx`(`next_attempt_at`),
    PRIMARY KEY (`lab_record_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

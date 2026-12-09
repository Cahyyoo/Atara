-- The SPR.QLAB lab code is now given when a sample's Sample ID is first filled
-- in, not when its barcode is made (lib/samples/lab-code.ts assignLabCodes).
ALTER TABLE `lab_records` MODIFY `lab_code` VARCHAR(191) NULL;

-- Samples that were given a code but never a Sample ID give it back: they get a
-- new one, on the day they are identified. Odoo keys on the record id, so the
-- copy it holds under the old code is removed first; the record is sent again
-- once it has its new code.
INSERT INTO `lab_odoo_sync_queue` (`lab_record_id`, `lab_code`, `action`, `enqueued_at`, `attempts`, `next_attempt_at`)
SELECT `id`, `lab_code`, 'delete', NOW(3), 0, NOW(3)
FROM `lab_records`
WHERE `parent_id` IS NULL AND `sample_ident` IS NULL AND `lab_code` IS NOT NULL
ON DUPLICATE KEY UPDATE `lab_code` = VALUES(`lab_code`), `action` = 'delete', `enqueued_at` = VALUES(`enqueued_at`),
  `attempts` = 0, `next_attempt_at` = VALUES(`next_attempt_at`), `last_error` = NULL;

UPDATE `lab_records`
SET `lab_code` = NULL, `sequence` = NULL
WHERE `parent_id` IS NULL AND `sample_ident` IS NULL;

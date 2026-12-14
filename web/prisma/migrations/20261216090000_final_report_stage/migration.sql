-- FINAL REPORT: the Database team's mark that a sample is done with for good,
-- after REPORT. It is now the last stage, so it is where a sample counts as
-- COMPLETED (stage-transition.ts); every write to it is refused there
-- (report-lock.ts) until the lab admin corrects its stage.
INSERT IGNORE INTO `lab_stages` (`id`, `key`, `name`, `sequence_order`, `description`)
VALUES ('final_report_stage', 'FINAL_REPORT', 'FINAL REPORT', 6,
  'Final report: the Database team marks the sample as fully done; its data is locked.');

-- Samples already in REPORT are no longer at the end: they wait for the
-- Database team, so they are in progress again.
UPDATE `lab_samples` s
JOIN `lab_stages` st ON st.`id` = s.`current_stage_id`
SET s.`status` = 'IN_PROGRESS'
WHERE st.`key` = 'REPORT' AND s.`status` = 'COMPLETED';

-- Odoo holds their status, so their records (and their sub-samples') are sent again.
INSERT INTO `lab_odoo_sync_queue` (`lab_record_id`, `lab_code`, `action`, `enqueued_at`, `attempts`, `next_attempt_at`)
SELECT r.`id`, r.`lab_code`, 'upsert', NOW(3), 0, NOW(3)
FROM `lab_records` r
LEFT JOIN `lab_records` p ON p.`id` = r.`parent_id`
JOIN `lab_samples` s ON s.`id` = COALESCE(r.`sample_id`, p.`sample_id`)
JOIN `lab_stages` st ON st.`id` = s.`current_stage_id`
WHERE st.`key` = 'REPORT' AND r.`lab_code` IS NOT NULL
ON DUPLICATE KEY UPDATE `lab_code` = VALUES(`lab_code`), `action` = 'upsert', `enqueued_at` = VALUES(`enqueued_at`),
  `attempts` = 0, `next_attempt_at` = VALUES(`next_attempt_at`), `last_error` = NULL;

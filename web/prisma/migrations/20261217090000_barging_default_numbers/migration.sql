-- A barging sample's default sub-samples go by their number alone, (1) to (3),
-- not (DEFAULT-1) to (DEFAULT-3): nobody has to write DEFAULT any more
-- (barging-subs.ts). Those already made are renamed, with their lab code and
-- Sample ID, and keep whatever results they hold. One whose sample already has
-- a sub called by that number is left as it is, rather than clash with it.

-- Odoo holds the sub code and the lab code, so the renamed records are sent
-- again; it knows them by their id.
INSERT INTO `lab_odoo_sync_queue` (`lab_record_id`, `lab_code`, `action`, `enqueued_at`, `attempts`, `next_attempt_at`)
SELECT r.`id`, REPLACE(r.`lab_code`, ' (DEFAULT-', ' ('), 'upsert', NOW(3), 0, NOW(3)
FROM `lab_records` r
LEFT JOIN `lab_records` s ON s.`parent_id` = r.`parent_id` AND s.`sub_code` = REPLACE(r.`sub_code`, 'DEFAULT-', '')
WHERE r.`parent_id` IS NOT NULL AND r.`sub_code` IN ('DEFAULT-1', 'DEFAULT-2', 'DEFAULT-3')
  AND r.`lab_code` IS NOT NULL AND s.`id` IS NULL
ON DUPLICATE KEY UPDATE `lab_code` = VALUES(`lab_code`), `action` = 'upsert', `enqueued_at` = VALUES(`enqueued_at`),
  `attempts` = 0, `next_attempt_at` = VALUES(`next_attempt_at`), `last_error` = NULL;

UPDATE `lab_records` AS r
    LEFT JOIN `lab_records` AS s ON s.`parent_id` = r.`parent_id` AND s.`sub_code` = REPLACE(r.`sub_code`, 'DEFAULT-', '')
SET
    r.`lab_code` = REPLACE(r.`lab_code`, ' (DEFAULT-', ' ('),
    r.`sample_ident` = REPLACE(r.`sample_ident`, ' (DEFAULT-', ' ('),
    r.`sub_code` = REPLACE(r.`sub_code`, 'DEFAULT-', '')
WHERE r.`parent_id` IS NOT NULL AND r.`sub_code` IN ('DEFAULT-1', 'DEFAULT-2', 'DEFAULT-3') AND s.`id` IS NULL;

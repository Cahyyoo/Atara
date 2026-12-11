-- A barging sample's first three sub-samples are called Default, not 200:
-- those already made are renamed, with their lab code and Sample ID, and keep
-- whatever results they hold. Only under a sample whose code is BG.
UPDATE `lab_records` AS r
    JOIN `lab_master_options` AS o ON o.`id` = r.`non_prod_id` AND o.`kind` = 'NON_PROD' AND o.`code` = 'BG'
SET
    r.`lab_code` = REPLACE(r.`lab_code`, ' (200-', ' (DEFAULT-'),
    r.`sample_ident` = REPLACE(r.`sample_ident`, ' (200-', ' (DEFAULT-'),
    r.`sub_code` = REPLACE(r.`sub_code`, '200-', 'DEFAULT-')
WHERE r.`parent_id` IS NOT NULL AND r.`sub_code` IN ('200-1', '200-2', '200-3');

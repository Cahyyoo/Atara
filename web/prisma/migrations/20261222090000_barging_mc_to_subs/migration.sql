-- A barging sample's moisture weighing is kept on its three MC subs, never on
-- its title (samples/[code]/weights). Weighings saved before that were on the
-- title: copied here onto its MC subs that have none yet, then cleared from
-- every title that has MC subs.

UPDATE `lab_records` AS sub
JOIN `lab_records` AS title ON sub.`parent_id` = title.`id`
SET sub.`mc_wp` = title.`mc_wp`, sub.`mc_w0` = title.`mc_w0`, sub.`mc_wd` = title.`mc_wd`
WHERE sub.`sub_code` IN ('MC-1', 'MC-2', 'MC-3')
  AND sub.`mc_wp` IS NULL AND sub.`mc_w0` IS NULL AND sub.`mc_wd` IS NULL
  AND (title.`mc_wp` IS NOT NULL OR title.`mc_w0` IS NOT NULL OR title.`mc_wd` IS NOT NULL);

-- Derived table: MySQL refuses a subquery on the table being updated.
UPDATE `lab_records` AS title
JOIN (SELECT DISTINCT `parent_id` FROM `lab_records` WHERE `sub_code` IN ('MC-1', 'MC-2', 'MC-3')) AS mc
  ON mc.`parent_id` = title.`id`
SET title.`mc_wp` = NULL, title.`mc_w0` = NULL, title.`mc_wd` = NULL;

-- A sample's number ("No Sample") may be text -- "A12", "919-B" -- not only
-- digits. The numbers already there stay as they read.
ALTER TABLE `lab_records` MODIFY `sequence_no` VARCHAR(32) NULL;

-- A BLANK is prepared again and again with the same identity, so its Sample ID
-- repeats. The unique index becomes a plain one; every other id is still kept
-- to one record by the code that writes it.
DROP INDEX `lab_records_sample_ident_key` ON `lab_records`;

CREATE INDEX `lab_records_sample_ident_idx` ON `lab_records`(`sample_ident`);

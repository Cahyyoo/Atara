-- The order the Sample Database and Enter Results lists open in: newest
-- measured first. Without it every page of 25 read and sorted the whole table.
CREATE INDEX `lab_records_measurement_finished_shift_date_sequence_idx` ON `lab_records`(`measurement_finished`, `shift_date`, `sequence`);

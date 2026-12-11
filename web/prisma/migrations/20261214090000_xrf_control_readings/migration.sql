-- A reading of a reference sample ("O184"), put through the XRF to see that it
-- still reads true. It has no barcode and no lab code: only the name on the
-- instrument's sheet and the time it was measured, which together name the
-- reading -- so pasting the same sheet twice does not store it twice.
ALTER TABLE `lab_records` ADD COLUMN `control_ident` VARCHAR(32) NULL;
CREATE UNIQUE INDEX `lab_records_control_ident_measurement_finished_key` ON `lab_records`(`control_ident`, `measurement_finished`);

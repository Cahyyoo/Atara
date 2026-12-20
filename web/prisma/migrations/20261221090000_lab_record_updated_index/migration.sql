-- The phone's offline pack asks for the records changed since its last copy.
CREATE INDEX `lab_records_updatedAt_idx` ON `lab_records`(`updatedAt`);

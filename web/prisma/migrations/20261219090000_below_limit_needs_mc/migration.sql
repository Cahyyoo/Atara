-- An assay read below the detection limit keeps its "<" next to the number,
-- and the preparator can say a sample needs no moisture-content weighing.
ALTER TABLE `lab_records` ADD COLUMN `below_limit` JSON NULL,
    ADD COLUMN `needs_mc` BOOLEAN NOT NULL DEFAULT true;

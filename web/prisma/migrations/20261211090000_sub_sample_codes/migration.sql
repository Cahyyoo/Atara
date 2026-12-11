-- A sixth master list: the sub-sample codes a preparator ticks on the phone
-- while filling in a sample's identity.
ALTER TABLE `lab_master_options`
    MODIFY `kind` ENUM('PLACE', 'ROCK_TYPE', 'NON_PROD', 'PIT', 'SIR', 'SUB') NOT NULL;

-- The codes the lab already uses.
INSERT IGNORE INTO `lab_master_options` (`id`, `kind`, `code`, `sortOrder`, `is_active`, `createdAt`, `updatedAt`) VALUES
    ('sub-code-minus-20', 'SUB', '-20', 0, 1, NOW(3), NOW(3)),
    ('sub-code-minus-10', 'SUB', '-10', 1, 1, NOW(3), NOW(3)),
    ('sub-code-minus-3', 'SUB', '-3', 2, 1, NOW(3), NOW(3)),
    ('sub-code-80', 'SUB', '80', 3, 1, NOW(3), NOW(3)),
    ('sub-code-200', 'SUB', '200', 4, 1, NOW(3), NOW(3)),
    ('sub-code-rep', 'SUB', 'REP', 5, 1, NOW(3), NOW(3)),
    ('sub-code-dp', 'SUB', 'DP', 6, 1, NOW(3), NOW(3));

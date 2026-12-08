-- 3D quotations: the customer sends the quote to sales (SUBMITTED), sales approve it; staff discounts wait for
-- admin approval.
ALTER TABLE `Quote3D` MODIFY `status` ENUM('DRAFT', 'SHARED', 'CUSTOMER_EDITED', 'SUBMITTED', 'FINALIZED', 'CONVERTED_TO_PROJECT', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT';
ALTER TABLE `Quote3D` ADD COLUMN `submittedAt` DATETIME(3) NULL, ADD COLUMN `discountRequest` JSON NULL;

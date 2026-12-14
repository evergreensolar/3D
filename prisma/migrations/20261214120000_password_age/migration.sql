-- Password age for direct (password) sign-in: change every 7 days, refused after 10 days.
-- Existing users start their clock now, so nobody is locked out by the upgrade.
ALTER TABLE `User` ADD COLUMN `passwordChangedAt` DATETIME(3) NULL,
    ADD COLUMN `mustChangePassword` BOOLEAN NOT NULL DEFAULT false;
UPDATE `User` SET `passwordChangedAt` = CURRENT_TIMESTAMP(3) WHERE `passwordChangedAt` IS NULL;

-- One-time codes for staff: FIELD (site engineer sign-in) or RESET (forgot password)
ALTER TABLE `StaffOtp` ADD COLUMN `purpose` VARCHAR(191) NOT NULL DEFAULT 'FIELD';
CREATE INDEX `StaffOtp_purpose_userId_createdAt_idx` ON `StaffOtp`(`purpose`, `userId`, `createdAt`);

-- Designers belong to a design head's team
ALTER TABLE `User` ADD COLUMN `headId` VARCHAR(191) NULL;
CREATE INDEX `User_headId_idx` ON `User`(`headId`);
ALTER TABLE `User` ADD CONSTRAINT `User_headId_fkey` FOREIGN KEY (`headId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- Design requests: assigned designer (round robin / moved by the design head) and who actually did the work
ALTER TABLE `SurveyRequest` ADD COLUMN `assigneeId` VARCHAR(191) NULL,
    ADD COLUMN `assignedAt` DATETIME(3) NULL,
    ADD COLUMN `assignedHow` VARCHAR(16) NULL,
    ADD COLUMN `workedById` VARCHAR(191) NULL;

CREATE INDEX `SurveyRequest_assigneeId_status_idx` ON `SurveyRequest`(`assigneeId`, `status`);

ALTER TABLE `SurveyRequest` ADD CONSTRAINT `SurveyRequest_assigneeId_fkey` FOREIGN KEY (`assigneeId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SurveyRequest` ADD CONSTRAINT `SurveyRequest_workedById_fkey` FOREIGN KEY (`workedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

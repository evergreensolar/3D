-- A survey can get a new design request that replaces the earlier one (POST /design-requests with "replaces"),
-- so erpSurveyId is no longer unique on its own: (erpSurveyId, surveySeq) is, which still stops two requests
-- being made for the same step (a retried create). Existing rows get surveySeq 0; nothing is copied or deleted.
-- The new unique index is made before the old one is dropped, so the survey id is never left unguarded.

-- AlterTable
ALTER TABLE `SurveyRequest` ADD COLUMN `surveySeq` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `replacesId` VARCHAR(191) NULL;

-- CreateIndex (also serves look-ups by erpSurveyId)
CREATE UNIQUE INDEX `SurveyRequest_erpSurveyId_surveySeq_key` ON `SurveyRequest`(`erpSurveyId`, `surveySeq`);

-- DropIndex
DROP INDEX `SurveyRequest_erpSurveyId_key` ON `SurveyRequest`;

-- CreateIndex
CREATE UNIQUE INDEX `SurveyRequest_replacesId_key` ON `SurveyRequest`(`replacesId`);

-- AddForeignKey
ALTER TABLE `SurveyRequest` ADD CONSTRAINT `SurveyRequest_replacesId_fkey` FOREIGN KEY (`replacesId`) REFERENCES `SurveyRequest`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: Idempotency-Key answers, kept 24 hours
CREATE TABLE `ErpIdempotency` (
    `id` VARCHAR(191) NOT NULL,
    `erpClientId` VARCHAR(191) NOT NULL,
    `key` VARCHAR(200) NOT NULL,
    `requestHash` VARCHAR(64) NOT NULL,
    `path` VARCHAR(300) NOT NULL,
    `status` INTEGER NULL,
    `body` MEDIUMTEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ErpIdempotency_createdAt_idx`(`createdAt`),
    UNIQUE INDEX `ErpIdempotency_erpClientId_key_key`(`erpClientId`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ErpIdempotency` ADD CONSTRAINT `ErpIdempotency_erpClientId_fkey` FOREIGN KEY (`erpClientId`) REFERENCES `ErpClient`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

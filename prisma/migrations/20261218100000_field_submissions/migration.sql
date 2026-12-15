-- CreateTable
CREATE TABLE `FieldSubmission` (
    `id` VARCHAR(191) NOT NULL,
    `engineerId` VARCHAR(191) NOT NULL,
    `formId` VARCHAR(64) NOT NULL,
    `enquiryNo` VARCHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `roofSketch` JSON NULL,
    `customerName` VARCHAR(120) NOT NULL,
    `customerMobile` VARCHAR(16) NOT NULL,
    `customerEmail` VARCHAR(200) NULL,
    `status` ENUM('DRAFT', 'VERIFIED', 'SUBMITTED', 'COMPLETE') NOT NULL DEFAULT 'DRAFT',
    `otpId` VARCHAR(40) NULL,
    `otpHash` VARCHAR(64) NULL,
    `otpExpiresAt` DATETIME(3) NULL,
    `otpAttempts` INTEGER NOT NULL DEFAULT 0,
    `otpSentAt` DATETIME(3) NULL,
    `otpSends` INTEGER NOT NULL DEFAULT 0,
    `otpWindowAt` DATETIME(3) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `verifiedIp` VARCHAR(64) NULL,
    `submittedAt` DATETIME(3) NULL,
    `completedAt` DATETIME(3) NULL,
    `surveyId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `FieldSubmission_surveyId_key`(`surveyId`),
    INDEX `FieldSubmission_status_updatedAt_idx`(`status`, `updatedAt`),
    UNIQUE INDEX `FieldSubmission_engineerId_formId_key`(`engineerId`, `formId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `FieldSubmissionFile` (
    `id` VARCHAR(191) NOT NULL,
    `submissionId` VARCHAR(191) NOT NULL,
    `slot` VARCHAR(48) NOT NULL,
    `type` VARCHAR(12) NOT NULL,
    `mimeType` VARCHAR(100) NOT NULL,
    `bytes` INTEGER NOT NULL,
    `parts` INTEGER NOT NULL,
    `uploadId` VARCHAR(36) NOT NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'AWAITING',
    `storageKey` VARCHAR(300) NULL,
    `sha256` VARCHAR(64) NULL,
    `storedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `FieldSubmissionFile_submissionId_slot_key`(`submissionId`, `slot`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `FieldSubmission` ADD CONSTRAINT `FieldSubmission_engineerId_fkey` FOREIGN KEY (`engineerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `FieldSubmission` ADD CONSTRAINT `FieldSubmission_surveyId_fkey` FOREIGN KEY (`surveyId`) REFERENCES `SurveyRequest`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `FieldSubmissionFile` ADD CONSTRAINT `FieldSubmissionFile_submissionId_fkey` FOREIGN KEY (`submissionId`) REFERENCES `FieldSubmission`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


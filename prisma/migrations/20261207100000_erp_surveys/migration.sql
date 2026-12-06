-- AlterTable
ALTER TABLE `User` ADD COLUMN `erpUserId` VARCHAR(191) NULL,
    MODIFY `role` ENUM('ADMIN', 'DESIGNER', 'SALES', 'DESIGN_HEAD', 'SITE_ENGINEER') NOT NULL DEFAULT 'DESIGNER';

-- CreateTable
CREATE TABLE `ErpClient` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `apiKeyHash` VARCHAR(191) NOT NULL,
    `apiKeyPrefix` VARCHAR(191) NOT NULL,
    `signingSecret` VARCHAR(191) NOT NULL,
    `webhookUrl` TEXT NULL,
    `statusEvents` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `lastUsedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ErpClient_apiKeyHash_key`(`apiKeyHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SurveyRequest` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `erpClientId` VARCHAR(191) NULL,
    `erpSurveyId` VARCHAR(191) NOT NULL,
    `erpProjectId` VARCHAR(191) NULL,
    `payload` JSON NOT NULL,
    `payloadHash` VARCHAR(191) NOT NULL,
    `status` ENUM('RECEIVED', 'ROUTED_TO_HUMAN', 'AI_DRAFTING', 'WAITING_ENGINEER', 'AI_DRAFT_READY', 'DESIGN_IN_PROGRESS', 'DESIGN_HEAD_REVIEW', 'SENT_TO_CUSTOMER', 'REVISION', 'APPROVED', 'FINAL_READY', 'CANCELLED') NOT NULL DEFAULT 'RECEIVED',
    `route` ENUM('AI', 'HUMAN') NOT NULL,
    `routeReason` VARCHAR(191) NOT NULL,
    `routeNote` TEXT NOT NULL,
    `aiEligible` BOOLEAN NOT NULL DEFAULT false,
    `mandatoryReview` BOOLEAN NOT NULL DEFAULT false,
    `customerName` VARCHAR(191) NOT NULL,
    `customerMobile` VARCHAR(191) NOT NULL,
    `address` TEXT NOT NULL,
    `latitude` DOUBLE NOT NULL,
    `longitude` DOUBLE NOT NULL,
    `roofType` VARCHAR(191) NOT NULL,
    `capacityKw` DOUBLE NOT NULL,
    `engineerId` VARCHAR(191) NULL,
    `projectId` VARCHAR(191) NULL,
    `completedAt` DATETIME(3) NULL,
    `cancelledReason` TEXT NULL,
    `deliverables` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `SurveyRequest_code_key`(`code`),
    UNIQUE INDEX `SurveyRequest_erpSurveyId_key`(`erpSurveyId`),
    UNIQUE INDEX `SurveyRequest_projectId_key`(`projectId`),
    INDEX `SurveyRequest_status_updatedAt_idx`(`status`, `updatedAt`),
    INDEX `SurveyRequest_updatedAt_idx`(`updatedAt`),
    INDEX `SurveyRequest_engineerId_idx`(`engineerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SurveyFile` (
    `id` VARCHAR(191) NOT NULL,
    `surveyId` VARCHAR(191) NOT NULL,
    `slot` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `sourceUrl` TEXT NULL,
    `mimeType` VARCHAR(191) NOT NULL,
    `sizeBytes` INTEGER NOT NULL DEFAULT 0,
    `sha256` VARCHAR(191) NULL,
    `status` ENUM('PENDING', 'AWAITING', 'STORED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `storageKey` VARCHAR(191) NULL,
    `storedSha256` VARCHAR(191) NULL,
    `storedBytes` INTEGER NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `error` TEXT NULL,
    `uploadedBy` VARCHAR(191) NOT NULL DEFAULT 'erp',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SurveyFile_surveyId_slot_idx`(`surveyId`, `slot`),
    INDEX `SurveyFile_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SurveyEvent` (
    `id` VARCHAR(191) NOT NULL,
    `surveyId` VARCHAR(191) NOT NULL,
    `status` ENUM('RECEIVED', 'ROUTED_TO_HUMAN', 'AI_DRAFTING', 'WAITING_ENGINEER', 'AI_DRAFT_READY', 'DESIGN_IN_PROGRESS', 'DESIGN_HEAD_REVIEW', 'SENT_TO_CUSTOMER', 'REVISION', 'APPROVED', 'FINAL_READY', 'CANCELLED') NOT NULL,
    `by` VARCHAR(191) NOT NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SurveyEvent_surveyId_createdAt_idx`(`surveyId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ErpDelivery` (
    `id` VARCHAR(191) NOT NULL,
    `eventId` VARCHAR(191) NOT NULL,
    `event` VARCHAR(191) NOT NULL,
    `erpClientId` VARCHAR(191) NOT NULL,
    `surveyId` VARCHAR(191) NOT NULL,
    `payload` JSON NOT NULL,
    `status` ENUM('PENDING', 'DELIVERED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `lastStatus` INTEGER NULL,
    `lastResponse` TEXT NULL,
    `nextRetryAt` DATETIME(3) NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deliveredAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ErpDelivery_eventId_key`(`eventId`),
    INDEX `ErpDelivery_status_nextRetryAt_idx`(`status`, `nextRetryAt`),
    INDEX `ErpDelivery_surveyId_idx`(`surveyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StaffOtp` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `mobile` VARCHAR(191) NOT NULL,
    `codeHash` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `consumedAt` DATETIME(3) NULL,
    `ip` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `StaffOtp_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `User_erpUserId_key` ON `User`(`erpUserId`);

-- AddForeignKey
ALTER TABLE `SurveyRequest` ADD CONSTRAINT `SurveyRequest_erpClientId_fkey` FOREIGN KEY (`erpClientId`) REFERENCES `ErpClient`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SurveyRequest` ADD CONSTRAINT `SurveyRequest_engineerId_fkey` FOREIGN KEY (`engineerId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SurveyRequest` ADD CONSTRAINT `SurveyRequest_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SurveyFile` ADD CONSTRAINT `SurveyFile_surveyId_fkey` FOREIGN KEY (`surveyId`) REFERENCES `SurveyRequest`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SurveyEvent` ADD CONSTRAINT `SurveyEvent_surveyId_fkey` FOREIGN KEY (`surveyId`) REFERENCES `SurveyRequest`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ErpDelivery` ADD CONSTRAINT `ErpDelivery_erpClientId_fkey` FOREIGN KEY (`erpClientId`) REFERENCES `ErpClient`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ErpDelivery` ADD CONSTRAINT `ErpDelivery_surveyId_fkey` FOREIGN KEY (`surveyId`) REFERENCES `SurveyRequest`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


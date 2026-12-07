-- 3D Configurator Quotation module (additive only: new tables + FKs to User/Project/ErpClient).
-- CreateTable
CREATE TABLE `ConfiguratorBrand` (
    `id` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `logoUrl` TEXT NULL,
    `authorisedPartner` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ConfiguratorBrand_key_key`(`key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ConfiguratorPackage` (
    `id` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `type` ENUM('CONFIGURABLE', 'FIXED_KIT') NOT NULL DEFAULT 'CONFIGURABLE',
    `nameEn` VARCHAR(191) NOT NULL,
    `nameBn` VARCHAR(191) NOT NULL,
    `kwTier` DOUBLE NOT NULL,
    `basePrice` INTEGER NOT NULL,
    `defaults` JSON NOT NULL,
    `baselinePanelCount` INTEGER NOT NULL,
    `includedFloors` INTEGER NOT NULL DEFAULT 1,
    `includedCableM` DOUBLE NOT NULL DEFAULT 25,
    `extraPanelRate` INTEGER NOT NULL DEFAULT 0,
    `lockedSlots` JSON NULL,
    `erpMaterials` JSON NULL,
    `sort` INTEGER NOT NULL DEFAULT 0,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ConfiguratorPackage_key_key`(`key`),
    INDEX `ConfiguratorPackage_active_kwTier_idx`(`active`, `kwTier`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ConfiguratorSlot` (
    `id` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `nameEn` VARCHAR(191) NOT NULL,
    `nameBn` VARCHAR(191) NOT NULL,
    `descEn` TEXT NULL,
    `descBn` TEXT NULL,
    `modelKey` VARCHAR(191) NOT NULL,
    `badges` JSON NULL,
    `coach` JSON NULL,
    `sort` INTEGER NOT NULL DEFAULT 0,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ConfiguratorSlot_key_key`(`key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ConfiguratorOption` (
    `id` VARCHAR(191) NOT NULL,
    `slotKey` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `nameEn` VARCHAR(191) NOT NULL,
    `nameBn` VARCHAR(191) NOT NULL,
    `descEn` TEXT NULL,
    `descBn` TEXT NULL,
    `benefitEn` TEXT NULL,
    `benefitBn` TEXT NULL,
    `whyEn` TEXT NULL,
    `whyBn` TEXT NULL,
    `warrantyEn` TEXT NULL,
    `warrantyBn` TEXT NULL,
    `brandKey` VARCHAR(191) NULL,
    `spec` JSON NOT NULL,
    `terms` JSON NOT NULL,
    `rules` JSON NULL,
    `erpMaterials` JSON NULL,
    `coach` JSON NULL,
    `imageUrl` TEXT NULL,
    `modelUrl` TEXT NULL,
    `equipmentId` VARCHAR(191) NULL,
    `sort` INTEGER NOT NULL DEFAULT 0,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ConfiguratorOption_slotKey_key_key`(`slotKey`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ConfiguratorRule` (
    `id` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `data` JSON NOT NULL,
    `sort` INTEGER NOT NULL DEFAULT 0,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ConfiguratorRule_type_key_key`(`type`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Quote3D` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `status` ENUM('DRAFT', 'SHARED', 'CUSTOMER_EDITED', 'FINALIZED', 'CONVERTED_TO_PROJECT', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `erpInquiryId` VARCHAR(191) NULL,
    `erpCustomerId` VARCHAR(191) NULL,
    `erpClientId` VARCHAR(191) NULL,
    `customerName` VARCHAR(191) NOT NULL,
    `customerSalutation` ENUM('MR', 'MRS', 'MS', 'DR', 'NONE') NOT NULL DEFAULT 'NONE',
    `customerMobile` VARCHAR(191) NOT NULL,
    `customerEmail` VARCHAR(191) NULL,
    `address` TEXT NULL,
    `latitude` DOUBLE NULL,
    `longitude` DOUBLE NULL,
    `language` VARCHAR(191) NOT NULL DEFAULT 'bn',
    `siteInfo` JSON NULL,
    `answers` JSON NULL,
    `currentVersionId` VARCHAR(191) NULL,
    `shareTokenHash` VARCHAR(191) NULL,
    `shareTokenEnc` TEXT NULL,
    `shareExpiresAt` DATETIME(3) NULL,
    `sharedAt` DATETIME(3) NULL,
    `accessCodeHash` VARCHAR(191) NULL,
    `otpLockedUntil` DATETIME(3) NULL,
    `validUntil` DATETIME(3) NULL,
    `finalizedAt` DATETIME(3) NULL,
    `finalizedBy` VARCHAR(191) NULL,
    `projectId` VARCHAR(191) NULL,
    `viewCount` INTEGER NOT NULL DEFAULT 0,
    `lastViewedAt` DATETIME(3) NULL,
    `cancelledReason` TEXT NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Quote3D_code_key`(`code`),
    UNIQUE INDEX `Quote3D_currentVersionId_key`(`currentVersionId`),
    UNIQUE INDEX `Quote3D_shareTokenHash_key`(`shareTokenHash`),
    UNIQUE INDEX `Quote3D_projectId_key`(`projectId`),
    INDEX `Quote3D_status_updatedAt_idx`(`status`, `updatedAt`),
    INDEX `Quote3D_erpInquiryId_idx`(`erpInquiryId`),
    INDEX `Quote3D_createdById_idx`(`createdById`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Quote3DVersion` (
    `id` VARCHAR(191) NOT NULL,
    `quoteId` VARCHAR(191) NOT NULL,
    `versionNo` INTEGER NOT NULL,
    `selection` JSON NOT NULL,
    `result` JSON NOT NULL,
    `catalogSnapshot` JSON NOT NULL,
    `kw` DOUBLE NOT NULL,
    `panelCount` INTEGER NOT NULL,
    `floors` INTEGER NOT NULL,
    `totalPrice` INTEGER NOT NULL,
    `discount` INTEGER NOT NULL DEFAULT 0,
    `discountReason` TEXT NULL,
    `createdByType` VARCHAR(191) NOT NULL,
    `createdById` VARCHAR(191) NULL,
    `note` TEXT NULL,
    `finalizedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Quote3DVersion_quoteId_versionNo_key`(`quoteId`, `versionNo`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Quote3DEvent` (
    `id` VARCHAR(191) NOT NULL,
    `quoteId` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `actor` VARCHAR(191) NOT NULL,
    `meta` JSON NULL,
    `ip` VARCHAR(191) NULL,
    `userAgent` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Quote3DEvent_quoteId_createdAt_idx`(`quoteId`, `createdAt`),
    INDEX `Quote3DEvent_type_createdAt_idx`(`type`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Quote3DOtp` (
    `id` VARCHAR(191) NOT NULL,
    `quoteId` VARCHAR(191) NOT NULL,
    `mobile` VARCHAR(191) NOT NULL,
    `codeHash` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `consumedAt` DATETIME(3) NULL,
    `ip` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Quote3DOtp_quoteId_createdAt_idx`(`quoteId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Quote3DDelivery` (
    `id` VARCHAR(191) NOT NULL,
    `eventId` VARCHAR(191) NOT NULL,
    `event` VARCHAR(191) NOT NULL,
    `erpClientId` VARCHAR(191) NOT NULL,
    `quoteId` VARCHAR(191) NOT NULL,
    `payload` JSON NOT NULL,
    `status` ENUM('PENDING', 'DELIVERED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `lastStatus` INTEGER NULL,
    `lastResponse` TEXT NULL,
    `nextRetryAt` DATETIME(3) NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deliveredAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Quote3DDelivery_eventId_key`(`eventId`),
    INDEX `Quote3DDelivery_status_nextRetryAt_idx`(`status`, `nextRetryAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ConfiguratorOption` ADD CONSTRAINT `ConfiguratorOption_slotKey_fkey` FOREIGN KEY (`slotKey`) REFERENCES `ConfiguratorSlot`(`key`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3D` ADD CONSTRAINT `Quote3D_erpClientId_fkey` FOREIGN KEY (`erpClientId`) REFERENCES `ErpClient`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3D` ADD CONSTRAINT `Quote3D_currentVersionId_fkey` FOREIGN KEY (`currentVersionId`) REFERENCES `Quote3DVersion`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3D` ADD CONSTRAINT `Quote3D_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3D` ADD CONSTRAINT `Quote3D_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3DVersion` ADD CONSTRAINT `Quote3DVersion_quoteId_fkey` FOREIGN KEY (`quoteId`) REFERENCES `Quote3D`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3DEvent` ADD CONSTRAINT `Quote3DEvent_quoteId_fkey` FOREIGN KEY (`quoteId`) REFERENCES `Quote3D`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3DOtp` ADD CONSTRAINT `Quote3DOtp_quoteId_fkey` FOREIGN KEY (`quoteId`) REFERENCES `Quote3D`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3DDelivery` ADD CONSTRAINT `Quote3DDelivery_erpClientId_fkey` FOREIGN KEY (`erpClientId`) REFERENCES `ErpClient`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Quote3DDelivery` ADD CONSTRAINT `Quote3DDelivery_quoteId_fkey` FOREIGN KEY (`quoteId`) REFERENCES `Quote3D`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


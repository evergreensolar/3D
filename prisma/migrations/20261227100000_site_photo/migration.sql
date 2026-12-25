-- The saved satellite photo of a site, laid under the 3D model (lib/site-photo.ts): what it shows, where it is stored
-- and when it is tried again after a failed download. One new table; nothing existing is changed.

-- CreateTable
CREATE TABLE `SitePhoto` (
    `id` CHAR(32) NOT NULL,
    `projectId` VARCHAR(191) NOT NULL,
    `lat` DOUBLE NOT NULL,
    `lng` DOUBLE NOT NULL,
    `release` INTEGER NULL,
    `across` DOUBLE NOT NULL,
    `zoom` INTEGER NULL,
    `storageKey` VARCHAR(300) NULL,
    `attribution` VARCHAR(300) NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `lastError` TEXT NULL,
    `nextTryAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SitePhoto_projectId_createdAt_idx`(`projectId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

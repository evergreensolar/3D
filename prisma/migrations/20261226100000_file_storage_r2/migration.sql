-- Files on Cloudflare R2: one row for each stored file (is it on R2, is it still on the server's disk), the stage the
-- storage is in, and a log of what the clean-up did. Three new tables; nothing existing is changed.

-- CreateTable
CREATE TABLE `StorageObject` (
    `id` CHAR(64) NOT NULL,
    `key` VARCHAR(700) NOT NULL,
    `state` VARCHAR(10) NOT NULL,
    `gen` INTEGER NOT NULL DEFAULT 0,
    `onR2` BOOLEAN NOT NULL DEFAULT false,
    `size` DOUBLE NOT NULL DEFAULT 0,
    `contentType` VARCHAR(200) NULL,
    `sha256` CHAR(64) NULL,
    `etag` VARCHAR(100) NULL,
    `localTag` VARCHAR(60) NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `lastError` TEXT NULL,
    `nextTryAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `copiedAt` DATETIME(3) NULL,
    `localDeletedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `StorageObject_state_nextTryAt_idx`(`state`, `nextTryAt`),
    INDEX `StorageObject_localDeletedAt_idx`(`localDeletedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StorageState` (
    `id` VARCHAR(20) NOT NULL,
    `stage` VARCHAR(12) NOT NULL,
    `data` JSON NOT NULL,
    `rev` INTEGER NOT NULL DEFAULT 0,
    `leaseBy` VARCHAR(120) NULL,
    `leaseUntil` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StorageLog` (
    `id` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `action` VARCHAR(20) NOT NULL,
    `key` VARCHAR(700) NOT NULL,
    `size` DOUBLE NOT NULL DEFAULT 0,
    `sha256` CHAR(64) NULL,
    `note` TEXT NULL,

    INDEX `StorageLog_at_idx`(`at`),
    INDEX `StorageLog_action_at_idx`(`action`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

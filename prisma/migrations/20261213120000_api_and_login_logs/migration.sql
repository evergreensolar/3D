-- Lock the ERP link to PVERP, and log every API call and every sign-in.
ALTER TABLE `ErpClient` ADD COLUMN `allowedDomain` VARCHAR(191) NULL;
ALTER TABLE `ErpClient` ADD COLUMN `fileHosts` TEXT NULL;
ALTER TABLE `ErpClient` ADD COLUMN `allowedIps` TEXT NULL;
ALTER TABLE `ErpClient` ADD COLUMN `ipLock` BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE `ApiLog` (
    `id` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `direction` VARCHAR(191) NOT NULL,
    `erpClientId` VARCHAR(191) NULL,
    `clientName` VARCHAR(191) NULL,
    `what` VARCHAR(191) NULL,
    `method` VARCHAR(191) NOT NULL,
    `url` TEXT NOT NULL,
    `status` INTEGER NULL,
    `ok` BOOLEAN NOT NULL,
    `blocked` BOOLEAN NOT NULL DEFAULT false,
    `ms` INTEGER NOT NULL,
    `ip` VARCHAR(191) NULL,
    `ipChain` TEXT NULL,
    `error` TEXT NULL,
    `reqBody` MEDIUMTEXT NULL,
    `resBody` MEDIUMTEXT NULL,
    `reqBytes` INTEGER NULL,
    `resBytes` INTEGER NULL,

    INDEX `ApiLog_at_idx`(`at`),
    INDEX `ApiLog_erpClientId_at_idx`(`erpClientId`, `at`),
    INDEX `ApiLog_direction_at_idx`(`direction`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `LoginLog` (
    `id` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `kind` VARCHAR(191) NOT NULL,
    `ok` BOOLEAN NOT NULL,
    `userId` VARCHAR(191) NULL,
    `who` VARCHAR(191) NULL,
    `detail` TEXT NULL,
    `ip` VARCHAR(191) NULL,
    `userAgent` TEXT NULL,

    INDEX `LoginLog_at_idx`(`at`),
    INDEX `LoginLog_userId_at_idx`(`userId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The IP shield: blocked addresses (by hand or automatic), addresses never blocked, and the security log
CREATE TABLE `IpBlock` (
    `ip` VARCHAR(64) NOT NULL,
    `reason` TEXT NOT NULL,
    `source` VARCHAR(16) NOT NULL,
    `until` DATETIME(3) NULL,
    `hits` INTEGER NOT NULL DEFAULT 0,
    `lastHitAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdBy` VARCHAR(180) NULL,
    PRIMARY KEY (`ip`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `IpAllow` (
    `ip` VARCHAR(64) NOT NULL,
    `note` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdBy` VARCHAR(180) NULL,
    PRIMARY KEY (`ip`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `SecurityEvent` (
    `id` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `ip` VARCHAR(64) NOT NULL,
    `kind` VARCHAR(24) NOT NULL,
    `path` TEXT NULL,
    `userAgent` TEXT NULL,
    `detail` TEXT NULL,
    INDEX `SecurityEvent_at_idx`(`at`),
    INDEX `SecurityEvent_ip_at_idx`(`ip`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

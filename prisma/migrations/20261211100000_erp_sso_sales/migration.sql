-- PVERP single sign-on tickets, nightly sales-team sync and round-robin lead assignment.
ALTER TABLE `User` ADD COLUMN `erpSyncedAt` DATETIME(3) NULL, ADD COLUMN `inRotation` BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE `ErpClient` ADD COLUMN `usersUrl` TEXT NULL, ADD COLUMN `usersSyncedAt` DATETIME(3) NULL, ADD COLUMN `usersSyncNote` TEXT NULL;
ALTER TABLE `Quote3D` ADD COLUMN `erpStatus` VARCHAR(191) NULL, ADD COLUMN `assignedAt` DATETIME(3) NULL;

CREATE TABLE `SsoTicket` (
    `id` VARCHAR(191) NOT NULL,
    `tokenHash` VARCHAR(191) NOT NULL,
    `erpClientId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `next` TEXT NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `consumedAt` DATETIME(3) NULL,
    `ip` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SsoTicket_tokenHash_key`(`tokenHash`),
    INDEX `SsoTicket_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SsoTicket` ADD CONSTRAINT `SsoTicket_erpClientId_fkey` FOREIGN KEY (`erpClientId`) REFERENCES `ErpClient`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

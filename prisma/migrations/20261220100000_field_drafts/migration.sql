CREATE TABLE `FieldDraft` (
    `id` VARCHAR(191) NOT NULL,
    `engineerId` VARCHAR(191) NOT NULL,
    `formId` VARCHAR(40) NOT NULL,
    `enquiryNo` VARCHAR(80) NOT NULL,
    `customerName` VARCHAR(200) NOT NULL,
    `step` VARCHAR(20) NOT NULL,
    `data` JSON NOT NULL,
    `photos` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `FieldDraft_engineerId_updatedAt_idx`(`engineerId`, `updatedAt`),
    UNIQUE INDEX `FieldDraft_engineerId_formId_key`(`engineerId`, `formId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `FieldDraft` ADD CONSTRAINT `FieldDraft_engineerId_fkey` FOREIGN KEY (`engineerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- 3D object library for the Design Studio (trees, ladders, stairs, walkways … uploaded by the design team)
CREATE TABLE `StudioObject` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `category` VARCHAR(24) NOT NULL,
    `size` JSON NOT NULL,
    `modelKey` VARCHAR(191) NOT NULL,
    `bytes` INTEGER NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `StudioObject_active_category_idx`(`active`, `category`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

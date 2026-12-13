-- PVERP progress webhook switch, and the previous signing secret kept for a while after a rotation
ALTER TABLE `ErpClient` ADD COLUMN `prevSigningSecret` VARCHAR(191) NULL,
    ADD COLUMN `prevSecretUntil` DATETIME(3) NULL,
    ADD COLUMN `progressEvents` BOOLEAN NOT NULL DEFAULT true;

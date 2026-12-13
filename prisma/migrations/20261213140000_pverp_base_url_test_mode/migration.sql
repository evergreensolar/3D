-- PVERP's base address and API token (for the portal's calls to PVERP), and a time-limited test mode.
ALTER TABLE `ErpClient` ADD COLUMN `baseUrl` TEXT NULL;
ALTER TABLE `ErpClient` ADD COLUMN `erpTokenEnc` TEXT NULL;
ALTER TABLE `ErpClient` ADD COLUMN `erpTokenLast4` VARCHAR(191) NULL;
ALTER TABLE `ErpClient` ADD COLUMN `testOpenUntil` DATETIME(3) NULL;

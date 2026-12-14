-- A salesperson's own customer link: website enquiries made from it go straight to them (not round robin)
ALTER TABLE `User` ADD COLUMN `salesRef` VARCHAR(24) NULL;
CREATE UNIQUE INDEX `User_salesRef_key` ON `User`(`salesRef`);

-- How a lead reached its first owner: LINK, ROUND_ROBIN, ERP or STAFF
ALTER TABLE `Quote3D` ADD COLUMN `leadSource` VARCHAR(16) NULL;

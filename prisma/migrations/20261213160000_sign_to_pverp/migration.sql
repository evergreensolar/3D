-- With PVERP's token set, the portal signs its calls to PVERP only when this is on.
ALTER TABLE `ErpClient` ADD COLUMN `signToPverp` BOOLEAN NOT NULL DEFAULT false;

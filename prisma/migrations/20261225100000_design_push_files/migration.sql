-- The approved design sent to PVERP: what PVERP did not store (or what the portal left out) and the files sent in
-- each attempt. Two new nullable columns; nothing is changed or deleted.

-- AlterTable
ALTER TABLE `ErpDelivery` ADD COLUMN `warning` TEXT NULL,
    ADD COLUMN `sentFiles` JSON NULL;

-- CreateIndex (the admins' bell: recent design pushes that need a look)
CREATE INDEX `ErpDelivery_event_updatedAt_idx` ON `ErpDelivery`(`event`, `updatedAt`);

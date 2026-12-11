-- Channel partners: a flag on sales users and a per-quote top-up.
ALTER TABLE `User` ADD COLUMN `channelPartner` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `Quote3D` ADD COLUMN `cpTopUp` INTEGER NOT NULL DEFAULT 0;

-- Design Studio autosave: the design as it is being drawn, kept until it is saved as a version
ALTER TABLE `Project` ADD COLUMN `designDraft` JSON NULL,
    ADD COLUMN `designDraftAt` DATETIME(3) NULL;

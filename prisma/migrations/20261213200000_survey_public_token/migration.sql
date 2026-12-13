-- The approved-design page link sent to PVERP (opens without sign-in)
ALTER TABLE `SurveyRequest` ADD COLUMN `publicToken` VARCHAR(191) NULL;
CREATE UNIQUE INDEX `SurveyRequest_publicToken_key` ON `SurveyRequest`(`publicToken`);

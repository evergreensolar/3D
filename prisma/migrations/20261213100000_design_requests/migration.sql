-- Design requests: the ERP sends a request against its site survey; the survey details stay in the ERP.
ALTER TABLE `SurveyRequest` MODIFY `payload` JSON NULL;
ALTER TABLE `SurveyRequest` ADD COLUMN `liveDetails` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `SurveyRequest` ADD COLUMN `requestNote` TEXT NULL;
ALTER TABLE `ErpClient` ADD COLUMN `surveyUrl` TEXT NULL;

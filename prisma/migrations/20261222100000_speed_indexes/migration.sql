-- Indexes for the sorts and look-ups that read whole tables (activity feed, quote lists, upcoming meetings,
-- new surveys, the AI scheduler's jobs by type).

-- CreateIndex
CREATE INDEX `ProjectEvent_createdAt_idx` ON `ProjectEvent`(`createdAt`);

-- CreateIndex
CREATE INDEX `Quote3D_updatedAt_idx` ON `Quote3D`(`updatedAt`);

-- CreateIndex
CREATE INDEX `Quote3D_createdById_updatedAt_idx` ON `Quote3D`(`createdById`, `updatedAt`);

-- CreateIndex
CREATE INDEX `Quote3D_createdById_assignedAt_idx` ON `Quote3D`(`createdById`, `assignedAt`);

-- CreateIndex
CREATE INDEX `Meeting_status_startsAt_idx` ON `Meeting`(`status`, `startsAt`);

-- CreateIndex
CREATE INDEX `SurveyRequest_status_createdAt_idx` ON `SurveyRequest`(`status`, `createdAt`);

-- CreateIndex
CREATE INDEX `Job_type_createdAt_idx` ON `Job`(`type`, `createdAt`);

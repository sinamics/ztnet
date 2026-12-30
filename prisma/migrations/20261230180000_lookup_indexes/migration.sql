-- CreateIndex
CREATE INDEX "ActivityLog_organizationId_createdAt_idx" ON "ActivityLog"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "ActivityLog_performedById_createdAt_idx" ON "ActivityLog"("performedById", "createdAt");

-- CreateIndex
CREATE INDEX "Messages_organizationId_createdAt_idx" ON "Messages"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "NetworkMemberNotation_nodeid_idx" ON "NetworkMemberNotation"("nodeid");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "network_authorId_idx" ON "network"("authorId");

-- CreateIndex
CREATE INDEX "network_organizationId_idx" ON "network"("organizationId");

-- CreateIndex
CREATE INDEX "network_members_nwid_idx" ON "network_members"("nwid");


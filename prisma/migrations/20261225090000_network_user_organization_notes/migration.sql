-- CreateTable
CREATE TABLE "NetworkNote" (
    "nwid" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "NetworkNote_pkey" PRIMARY KEY ("nwid")
);

-- CreateTable
CREATE TABLE "UserNote" (
    "userId" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "UserNote_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "OrganizationNote" (
    "organizationId" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "OrganizationNote_pkey" PRIMARY KEY ("organizationId")
);

-- AddForeignKey
ALTER TABLE "NetworkNote" ADD CONSTRAINT "NetworkNote_nwid_fkey" FOREIGN KEY ("nwid") REFERENCES "network"("nwid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserNote" ADD CONSTRAINT "UserNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationNote" ADD CONSTRAINT "OrganizationNote_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

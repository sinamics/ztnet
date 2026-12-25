-- DropForeignKey
ALTER TABLE "NetworkMemberNotation" DROP CONSTRAINT "NetworkMemberNotation_notationId_fkey";

-- AddForeignKey
ALTER TABLE "NetworkMemberNotation" ADD CONSTRAINT "NetworkMemberNotation_notationId_fkey" FOREIGN KEY ("notationId") REFERENCES "Notation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

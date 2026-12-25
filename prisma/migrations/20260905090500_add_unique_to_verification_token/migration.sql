-- DropIndex
DROP INDEX "VerificationToken_identifier_type_idx";

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_type_key" ON "VerificationToken"("identifier", "type");

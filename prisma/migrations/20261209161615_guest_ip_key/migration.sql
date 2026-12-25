-- DropIndex
DROP INDEX "GuestVisitor_ip_key";

-- AlterTable
ALTER TABLE "GuestVisitor" ADD COLUMN "ipKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "GuestVisitor_ipKey_key" ON "GuestVisitor"("ipKey");

-- 回填：IPv4 行身份键就是地址本身；IPv6 老行留空，首次访问时由应用补齐（按 /64 归一）
UPDATE "GuestVisitor" SET "ipKey" = "ip" WHERE "ip" NOT LIKE '%:%';

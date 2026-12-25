-- CreateTable
CREATE TABLE "GuestVisitor" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "country" TEXT,
    "province" TEXT,
    "city" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GuestVisitor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AskGuestDailyUsage" (
    "day" TEXT NOT NULL PRIMARY KEY,
    "usedTokens" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "GuestVisitor_userId_key" ON "GuestVisitor"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "GuestVisitor_ip_key" ON "GuestVisitor"("ip");

-- CreateIndex
CREATE UNIQUE INDEX "GuestVisitor_name_key" ON "GuestVisitor"("name");

-- CreateIndex
CREATE INDEX "GuestVisitor_lastSeenAt_idx" ON "GuestVisitor"("lastSeenAt");

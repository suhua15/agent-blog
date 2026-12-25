/*
  Warnings:

  - You are about to drop the `AskMessage` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `AskStep` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `AskSurfaceEvent` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "AskMessage";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "AskStep";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "AskSurfaceEvent";
PRAGMA foreign_keys=on;

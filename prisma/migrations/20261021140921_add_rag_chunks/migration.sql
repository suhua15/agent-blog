-- AlterTable
ALTER TABLE "Article" ADD COLUMN "ragIndexBuildHash" TEXT;

-- CreateTable
CREATE TABLE "ArticleChunk" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "articleId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "sectionIndex" INTEGER NOT NULL,
    "heading" TEXT NOT NULL,
    "headingPath" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "termFrequency" JSONB NOT NULL,
    "tokenCount" INTEGER NOT NULL,
    "embeddingHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ArticleChunk_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArticleChunk_embeddingHash_fkey" FOREIGN KEY ("embeddingHash") REFERENCES "TextEmbedding" ("hash") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TextEmbedding" (
    "hash" TEXT NOT NULL PRIMARY KEY,
    "model" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "vector" BLOB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "ArticleChunk_articleId_idx" ON "ArticleChunk"("articleId");

-- CreateIndex
CREATE INDEX "ArticleChunk_embeddingHash_idx" ON "ArticleChunk"("embeddingHash");

-- CreateIndex
CREATE UNIQUE INDEX "ArticleChunk_articleId_ordinal_key" ON "ArticleChunk"("articleId", "ordinal");

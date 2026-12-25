-- 未发布的草稿标题：已发布文章的标题改写先落这一列，点「更新发布」才提升到 title
ALTER TABLE "Article" ADD COLUMN "draftTitle" TEXT;

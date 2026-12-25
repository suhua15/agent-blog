-- 数据迁移（无 schema 变更）：把历史 Visit.path 从 `/posts/**` 改写为 `/articles/**`。
--
-- 【为什么必须回填】Visit.path 存的是前端 `location.pathname`（见 src/components/analytics/VisitTracker.tsx）。
-- 后台的「阅读量」与「最热文章」按路径**精确匹配**文章 slug：src/lib/visits.ts 的 `getViewsByPath()` 做
-- `groupBy(['path'])`，调用方用键 `/articles/${slug}` 去取（api/admin/articles、api/admin/dashboard）。
-- 文章路由目录这次由 `(site)/posts/` 改为 `(site)/articles/`，若不回填，所有历史阅读量会静默归零。
--
-- 【为什么没有 schema 变更也要建迁移】数据改写必须跟 schema 变更一样可重放、可追溯：
-- 直接改本地库的话，别人的库与部署库不会跟着变。

-- 1. 归档首页 /posts → /articles
UPDATE "Visit" SET "path" = '/articles' WHERE "path" = '/posts';

-- 2. 文章详情 /posts/<slug> → /articles/<slug>（含任何子路径）
UPDATE "Visit" SET "path" = replace("path", '/posts/', '/articles/') WHERE "path" LIKE '/posts/%';

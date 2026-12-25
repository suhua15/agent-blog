# 13 · 站内检索 RAG 实施方案

> **状态**：✅ **1.1~3.3 已完成（2026-10-28）**；3.3 的文档、清理与无 Key/关闭开关验收已完成，干净环境部署与真实代码回滚仍待演练。关键词通道走 A 方案（FTS5 候选 + `bm25()` + 2-token 下界）；旧 `LIKE` / `rankSections` 与临时探针已删除。
> **设计依据**：[`12-站内检索RAG方案.md`](12-站内检索RAG方案.md)。12 回答「为什么这么做」，本文回答「按什么顺序、改哪些文件、怎么验收」。
> **冲突处理**：设计决策以 12 为准；本文只补施工顺序与验收。发现两者不一致，先改 12，再改本文。

---

## 0. 怎么用这份文档

- **一个里程碑 = 一个可 review 的提交**。不跨里程碑预写后面的文件。
- 每个里程碑结束必须跑完「验收」；不通过不进下一个。
- 每个阶段结束是一个**可独立上线的交付物**；阶段末做一次完整验收。
- 所有命令默认在仓库根目录执行；包管理器是 `pnpm`。

### 阶段与里程碑总览

| 阶段 | 里程碑 | 交付 | 阶段完成标志 |
|---|---|---|---|
| **1. 块 + BM25** | 1.1 切词与切块 | 纯函数可跑 | 可上线：关键词检索 |
| | 1.2 排序与结果 | 覆盖过滤 / 融合 / 结果纯函数 | |
| | 1.3 表、FTS5 与索引写入 | `ArticleChunk` + `chunk_fts` | |
| | 1.4 工具接线与发布触发 | `search_article_snippets` 走 FTS5 `bm25()` | |
| **2. 向量 + 混合** | 2.1 配置与 HTTP 客户端 | `rag.ts check` 可用 | 可上线：语义增强 |
| | 2.2 向量化与缓存写入 | 向量入库、可补链接 | |
| | 2.3 向量检索与融合 | 混合检索可用 | |
| | 2.4 后台配置入口 | 管理员可配置/测试/重建 | |
| **3. 运维收口** | 3.1 签名与重建命令 | 改规则可机械发现并重建 | 可上线：生产运维 |
| | 3.2 密钥轮换与后台状态 | 轮换不含 RAG 漏项 | |
| | 3.3 文档、回填与回滚 | 首次部署/回滚可执行 | |

---

## 1. 开工前准备

### 1.1 分支与备份

```bash
# 1. 停 dev server（SQLite 单写者，迁移会 database is locked）
# 2. 备份数据库：WAL 下不能直接拷主文件
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.DATABASE_URL.replace('file:',''));db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close();"
cp prisma/dev.db prisma/dev.db.bak-$(date +%Y%m%d-%H%M)
```

- 新建分支：`feat/rag-search`。
- 不新增依赖：`Intl.Segmenter`、`fetch`、`node:crypto` 都是内置。
- 不改 `.env`：Key 走 `Setting.apiKeyEnc`。

### 1.2 基线检查

```bash
pnpm lint
pnpm exec tsc --noEmit
```

先确认基线是绿的，后面才知道红的是谁。

### 1.3 目录骨架

```text
src/agent/rag/
├── shared/
├── tokenize/
├── chunking/
├── embedding/
├── indexing/
└── retrieval/
```

先只建目录，不预建空文件；每个里程碑只创建它需要的文件。

---

## 2. 阶段 1：块 + BM25

**阶段交付**：`search_article_snippets` 用「块 + FTS5 `bm25()`」替换旧字符串匹配；不需要 Key、不调 embedding。
**阶段门槛**：在 10~20 个真实问题上抽样，FTS5 `bm25()` 的 top-5 可用、没有明显跑偏。不通过就修切词/切块/候选 K，不进入阶段 2。

### 2.1 里程碑：切词与切块纯函数

**目标**：`tokenize` 与 `buildChunks` 可独立运行，固定样本输出稳定。

**新增文件**：

| 文件 | 内容 |
|---|---|
| `src/agent/rag/shared/types.ts` | `ChunkDraft`、`IndexedChunk`、`ScoredChunk`、`RetrievedHit`、`DegradedReason` |
| `src/agent/rag/tokenize/lexicon.ts` | `STOPWORDS`、`DOMAIN_TERMS` |
| `src/agent/rag/tokenize/tokenize.ts` | `tokenize` |
| `src/agent/rag/chunking/blocks.ts` | `splitBlocks`、`splitLongBlock` |
| `src/agent/rag/chunking/imagePlaceholder.ts` | `replaceImagesWithPlaceholder` |
| `src/agent/rag/chunking/breadcrumb.ts` | 标题路径栈 |
| `src/agent/rag/chunking/chunkSection.ts` | `chunkSection`、`buildChunks` |
| `src/agent/rag/indexing/signatureSamples.ts` | `SIGNATURE_SAMPLE_ARTICLE`、`SIGNATURE_SAMPLE_TEXTS` |

**实现顺序**：

1. `shared/types.ts`：只放类型，不引 `prisma`。
2. `tokenize/lexicon.ts`：最小停用词 + 小领域词表（先放 `数据库/服务器/编辑器/中间件` 等已知 2+1 词）。
3. `tokenize/tokenize.ts`：按 12 §5.2 的规则实现；同一函数服务查询与文档。
4. `chunking/blocks.ts`：区分段落 / 围栏代码块 / 连续表格行；超长按空行 → 换行 → 句末标点 → 硬切。
5. `chunking/imagePlaceholder.ts`：段落与表格里的 `![alt](url)` / `<img>` 换成 `[图片：alt]`（无 alt 用 `[图片]`）；URL 不进块文本；代码块内不替换。
6. `chunking/breadcrumb.ts`：按 `level` 维护栈；**空小节也要入栈**；`文首`（level 0）不入栈。
7. `chunking/chunkSection.ts`：`chunkMaxChars=1200`、`atomicBlockMaxChars=6000`、`chunkMinChars=200`、`chunkHardMaxChars=6500`；**代码块 >200 独立、≤200 并入段落；表格 >1,200 独立、≤1,200 并入段落**；小块合并只在同节内。
8. `buildChunks(title, content)`：复用 `splitMarkdownSections`，逐节调用 `chunkSection`，分配 `sectionIndex` 与连续 `ordinal`。
9. `indexing/signatureSamples.ts`：固定样本文覆盖多级标题、空小节、长段落、长代码块、表格、停用词、未识别段。
10. 临时验证脚本已在 3.3 删除；规则验证改走 `rag.ts verify` / `stats`。

**接口契约**：

```ts
export function tokenize(text: string): string[];

export interface ChunkDraft {
  ordinal: number;
  sectionIndex: number;
  heading: string;
  headingPath: string;
  text: string;
}

export function buildChunks(title: string, content: string): ChunkDraft[];
```

**验收**：

> 阶段 1 的临时探针已随 3.3 删除；以下固定样本仍进入 `computeIndexSignature`，改规则后用 `verify` + `reindex --changed` 观察是否触发重建。

固定样本的期望：

- `tokenize("部署事故")` = `部署, 事故`（无 `署事`）；
- `tokenize("前缀缓存怎么实现")` 含 `前缀, 缓存, 实现`，无 `存怎`、`么实`；
- `tokenize("服务器")` 含 `服务, 务器`；`tokenize("主从复制")` 含 `主从, 复制`；
- 领域词表生效时 `tokenize("数据库写锁")` = `数据库, 写锁`；
- `tokenize("锁")` 为空 → 兜底路径能处理；
- `agent-harness-sse` → **17 块**；1.1 节 **1 块**（1,005）；二 **1 块**（1,380）；2.2 节 **1 块**（5,642）；2.3 节 **3 块**（1,857 / 808 / 672）；最长 ≤ 6,500；
- 全站 8 篇已发布文章 → **40 块**；
- 图片：`![架构图](url)` → `[图片：架构图]`、`![](url)` → `[图片]`、`<img alt="架构图">` → `[图片：架构图]`；URL 不出现在块文本；代码块内不替换；
- `cancelRequest` 的 H4 不单独成节；2.2 的 `headingPath` = `二、模型的流式输出长什么样 > 2.2 工具调用的 JSON 碎片`。

**提交边界**：只含上述纯函数、类型、验证脚本；不碰数据库、不碰工具。

---

### 2.2 里程碑：排序与结果纯函数

**目标**：给定手写候选，覆盖过滤 / 融合 / 去重 / 装配可跑；不碰数据库。

**新增文件**：

| 文件 | 内容 |
|---|---|
| `src/agent/rag/retrieval/coverage.ts` | `requiredMatchedTokenCount`、`countMatchedTokens`，FTS5 候选过滤共用 |
| `src/agent/rag/retrieval/fusion.ts` | `normalizeMinMax`、`fuse` |
| `src/agent/rag/retrieval/mmr.ts` | `mmrSelect` |
| `src/agent/rag/retrieval/candidates.ts` | `mergeCandidates`、按 id 去重 |
| `src/agent/rag/retrieval/ranking.ts` | `compareScoredChunks` / `compareChunks`，统一确定性排序 |
| `src/agent/rag/retrieval/searchResult.ts` | `formatSearchResult`、`buildSnippet` |
| `src/agent/rag/shared/limits.ts` | `RAG_RESULT_LIMITS`（5 / 400 / 3,000） |

**实现顺序**：

1. `coverage.ts`：`requiredMatchedTokenCount(queryTokenCount)`（1 token → 1，≥2 token → 2）与 `countMatchedTokens(termFrequency, queryTokens)`；FTS5 候选过滤使用。
2. `fusion.ts`：逐路 min-max；`max===min` 返回 1；单路可用权重 1.0；缺失记 0；关键词分数按正分处理。
3. `mmr.ts`：第一条按 fused 直接录取；后续按 `0.7*fused - 0.3*maxJaccard`；同节上限 2，挡满后放宽。
4. `candidates.ts`：两路候选按 chunk id 合并；同一 id 的分数相加；**输入必须是已归一化、已乘权重的分数**，不要直接相加原始关键词分与余弦。
5. `searchResult.ts`：每条三行抬头（`[n] 文章标题：《…》` / `文章小节：…` / `文章id：…`）；片段围绕第一个**确实出现**的 token 开 400 字符；总预算 3,000；脚注按 12 §6.6。
6. 临时探针已删除；覆盖/fusion/MMR 由 `verify` 与固定查询 `eval` 覆盖。

**接口契约**：

```ts
export function requiredMatchedTokenCount(queryTokenCount: number): number;

export function countMatchedTokens(
  termFrequency: Readonly<Record<string, number>>,
  queryTokens: readonly string[],
): number;

export function normalizeMinMax(scores: readonly number[]): number[];

export function fuse(input: {
  vectorHits: readonly ScoredChunk[];
  bm25Hits: readonly ScoredChunk[];
  vectorAvailable: boolean;
  bm25Available: boolean;
}): Array<{ chunk: IndexedChunk; score: number }>;

export function mmrSelect(input: {
  candidates: ReadonlyArray<{ chunk: IndexedChunk; score: number }>;
  limit: number;
  relevanceWeight: number;
  diversityWeight: number;
  maxPerSection: number;
}): IndexedChunk[];

export function formatSearchResult(input: {
  hits: readonly RetrievedHit[];
  candidateCount: number;
  degraded: DegradedReason | null;
}): { content: string; footnote: string | null };
```

**验收**：

- 覆盖下限：查询 2 token 只命中 1 个 → 不进；查询 3+ token 只命中 1 个 → 不进；1 token 查询至少命中 1 个 → 进；
- `normalizeMinMax([5])` = `[1]`；`[3,3,3]` = `[1,1,1]`；
- 单路可用时 `fuse` 的权重是 1.0；
- MMR 例子（12 §6.5）选出 C 而不是 B；
- 同节上限：同一 `(articleId, sectionIndex)` 最多 2 条；
- 片段围绕命中词开窗；纯语义命中从块首开窗；
- 5 条结果 + 脚注 ≤ 3,000 字符。

**提交边界**：只含纯函数与验证脚本；不碰数据库、不碰工具。

---

### 2.3 里程碑：表与索引写入（无向量）

**目标**：`reindex --all` 把已发布文章写成块、词频与 `chunk_fts`；`verify` 能报告哈希、块数、FTS 行不一致；`embeddingHash` 全为 null，0 次 API。

**新增/修改文件**：

| 文件 | 动作 |
|---|---|
| `prisma/schema.prisma` | 新增 `ArticleChunk` / `TextEmbedding` / `Article.ragIndexBuildHash` |
| `prisma/migrations/<timestamp>_add_rag_chunks/migration.sql` | 生成（只建 Prisma 表；FTS 由 bootstrap 建） |
| `src/agent/rag/indexing/ftsSchema.ts` | 新增：`ensureRagFtsSchema`、`dropRagFtsSchema`、`buildFtsTokens`、`deleteFtsByArticle`、`writeFtsRows`、`readFtsRows` |
| `src/agent/rag/shared/store.ts` | 新增 `RagStore`（检索）/ `RagIndexStore`（索引） |
| `src/agent/rag/indexing/signature.ts` | `computeIndexSignature`（含切块/切词/FTS 配置；阶段 1 不含 embedding） |
| `src/agent/rag/indexing/indexArticle.ts` | `reindexArticle` |
| `src/agent/rag/indexing/reindex.ts` | `reindexAll` / `reindexStale` / `reindexChanged` |
| `src/agent/rag/indexing/reindexLock.ts` | `withArticleLock` |
| `scripts/rag.ts` | `reindex` / `stats` / `verify` / `ensure-fts` / `drop-fts` |

**实现顺序**：

1. schema：`ArticleChunk` 带 `ordinal/sectionIndex/heading/headingPath/text/termFrequency/tokenCount/embeddingHash`；`TextEmbedding` 先建空表；`Article.ragIndexBuildHash` 可空。
2. `pnpm prisma migrate dev --name add_rag_chunks`；`pnpm prisma generate`。FTS 不放进 migration：`prisma migrate dev` 会把虚拟表与 shadow tables 当 drift；改用下面的 `ensure-fts`。
3. `shared/store.ts`：`Pick<PrismaClient, 'article' | 'articleChunk' | 'textEmbedding' | 'setting' | '$executeRaw' | '$executeRawUnsafe' | '$queryRaw'>`；FTS 建表用 `$executeRawUnsafe`（固定 DDL），查询用 `$queryRaw`。
4. `indexing/signature.ts`：把切块/切词常量 + 停用词 + 领域词表 + FTS 配置（表名、`unicode61 remove_diacritics 0`、tokenchars）+ 样本输出序列化后哈希；`content` 先 `\r\n?` → `\n` 再哈希。
5. `indexing/ftsSchema.ts`：
   - `ensureRagFtsSchema` 幂等执行 `CREATE VIRTUAL TABLE IF NOT EXISTS` + 触发器；
   - `dropRagFtsSchema` 在生成下一笔 Prisma migration 前删表与触发器；
   - `buildFtsTokens` 用同一个 `tokenize` 生成空格串；
   - `deleteFtsByArticle` / `writeFtsRows` / `readFtsRows` 只接受事务客户端或 store，保证同一事务。
6. `indexing/indexArticle.ts`：
   - 读 `title/content/published`；
   - 未发布 → 删块 + 删 FTS + 清 hash，返回；
   - 算 hash；与 `ragIndexBuildHash` 相同 → 检查块数；块数对则只补缺失的 FTS 行，块数不对则整篇重建；
   - `buildChunks`；逐块 `tokenize(title + headingPath + text)` 算 `termFrequency/tokenCount/tokens`；
   - 事务内重新读快照，变了就回滚；否则 `deleteMany + create`、删旧 FTS、写新 FTS、置 hash；
   - 写操作用 `runWithWriteRetry`。
7. `indexing/reindexLock.ts`：`Map<articleId, Promise>` 串行。
8. `indexing/reindex.ts`：`reindexAll` / `reindexStale` / `reindexChanged`；三者都返回 `ReindexSummary`。
9. `scripts/rag.ts`：`ensure-fts` / `drop-fts`、`reindex --all|--stale|--changed`、`stats`（含 FTS 行数）、`verify`（hash + 块数 + FTS 行数/token 串）；`check` 先打印「未配置」。
10. 跑验收。

**接口契约**：

```ts
export type RagStore = Pick<
  PrismaClient,
  'articleChunk' | 'textEmbedding' | 'setting' | '$executeRaw' | '$executeRawUnsafe' | '$queryRaw'
>;

// 索引侧比检索侧多一个 article / transaction
export type RagIndexStore = RagStore & Pick<PrismaClient, 'article' | '$transaction'>;

export interface RetrievedHit {
  chunk: IndexedChunk;
  snippet: string;
}

export function computeIndexSignature(): string;

export function computeRagIndexBuildHash(input: {
  signature: string;
  model: string | null;
  dimensions: number | null;
  title: string;
  content: string;
}): string;

export async function ensureRagFtsSchema(store: RagStore): Promise<void>;

export function buildFtsTokens(input: {
  title: string;
  headingPath: string;
  text: string;
}): string;

export async function writeFtsRows(
  tx: Prisma.TransactionClient,
  articleId: string,
  rows: ReadonlyArray<{ id: string; tokens: string }>,
): Promise<void>;

export async function deleteFtsByArticle(
  tx: Prisma.TransactionClient,
  articleId: string,
): Promise<void>;

export type ReindexStatus = 'reindexed' | 'repaired' | 'unchanged' | 'deleted' | 'missing';

export interface ReindexResult {
  status: ReindexStatus;
}

export async function reindexArticle(
  articleId: string,
  deps: { store: RagIndexStore },
): Promise<ReindexResult>;
```

**验收**：

```bash
pnpm exec tsx scripts/rag.ts ensure-fts
pnpm exec tsx scripts/rag.ts reindex --all
pnpm exec tsx scripts/rag.ts stats
pnpm exec tsx scripts/rag.ts verify
```

- `ensure-fts` 连跑两次不报错；干净库跑完后 `chunk_fts` 存在；
- `stats`：块数 > 0、FTS 行数 = 块数、已向量化 0、待重建 0；
- 再跑一次 `reindex --all`：**0 次块/向量写入**（hash 命中）；手工删一条 FTS 行后再跑，能补回该行；
- 用 `MATCH '"部署"'` 能查到含该 token 的块；
- 临时把 `chunkMaxChars` 改成 900 → `verify` 报告全部文章不一致；
- 手工删一条 `ArticleChunk` → `verify` 报告块数不一致；`reindex --all` 能重建该篇；
- 手工把某篇 `ragIndexBuildHash` 置 null → `reindex --stale` 只重建它；
- 发布/取消发布/删除的触发此阶段**还没接**（1.4 接）。

**提交边界**：schema、索引写入、脚本；不碰工具、不接发布触发。

---

### 2.4 里程碑：工具接线与发布触发（阶段交付）

**目标**：`search_article_snippets` 走 FTS5 候选 + `bm25()`；发布/更新发布触发；草稿不触发；取消发布删块与 FTS 行；当前文章结果层排除；单 token 命中结果不返回。

**新增/修改文件**：

| 文件 | 动作 |
|---|---|
| `src/agent/rag/retrieval/loadChunks.ts` | 新增：`loadChunksByIds`（关键词候选回表）；`loadSearchableChunks` 只给向量 / 离线评测 |
| `src/agent/rag/retrieval/keywordIndex.ts` | 新增：`searchKeywordCandidates`，FTS5 `MATCH` + `-bm25()` + 2-token 下界 |
| `src/agent/rag/retrieval/coverage.ts` | 已存在：`requiredMatchedTokenCount` / `countMatchedTokens`，关键词候选过滤复用 |
| `src/agent/rag/retrieval/retrieveChunks.ts` | 新增：关键词候选 → 融合 → MMR |
| `src/agent/tool/searchArticleSnippets.ts` | 改：接入 `retrieveChunks`，删旧排序，改声明/上界 |
| `src/agent/tool/registry.ts` | 改：`ToolCallDeps.rag` |
| `src/agent/tool/index.ts` | 改：导出调整 |
| `src/agent/driver/loopDriver.ts` | 改：注入 `prisma` 与当前文章 id |
| `src/app/api/admin/articles/route.ts` | 改：POST 已发布时触发 |
| `src/app/api/admin/articles/[id]/route.ts` | 改：标题/正文/发布状态变化时清块 + 清 FTS + 触发；取消发布删块与 FTS |

**实现顺序**：

1. `loadChunks.ts`：`loadChunksByIds(ids)` 只按 id 回表，带 `published + ragIndexBuildHash != null` 过滤；select 含 `sectionIndex/heading/text/termFrequency/tokenCount/embeddingHash/article`。向量通道的 `loadSearchableChunks` 到阶段 2 再加。
2. `coverage.ts`：`requiredMatchedTokenCount(queryTokenCount)`（1 → 1，≥2 → 2）与 `countMatchedTokens(termFrequency, queryTokens)`；FTS5 候选过滤使用。
3. `keywordIndex.ts`：
   - 输入是 `retrieveChunks.ts` 已 `tokenize(query)`、去重、封顶 16 的 token；
   - 1 token：`MATCH '"t"'`；2 token：`MATCH '"a" AND "b"'`；≥3 token：`MATCH '"a" OR "b" OR ...'`；
   - SQL 取 `-bm25(chunk_fts) AS keywordScore`，`articleId <> ?`（有当前文章时），`ORDER BY keywordScore DESC LIMIT K`（`K = max(limit * 10, 50)`）；
   - `loadChunksByIds` 回表 → 覆盖下界过滤 → 按 `limit * 3` 返回 `ScoredChunk[]`；
   - 补确定性 tie-break：`keywordScore desc → updatedAt desc → articleId → ordinal`。
4. `retrieveChunks.ts`：`keywordIndex` 候选 → `fuse`（内部 `mergeCandidates`，阶段 1 向量不可用，权重 1.0）→ `mmrSelect` → `formatSearchResult`。**阶段 1 返回 `degraded: null`**：关键词是唯一通道，不是降级，不显示「语义检索未启用」的脚注；阶段 2 才区分 `vector_disabled` / `vector_unavailable`。
5. 旧 `rankSections` / `splitQueryTerms` / `countOccurrences` 直接删除；不再保留旧新对比脚本（用户明确要求旧代码删掉）。
6. `searchArticleSnippets.ts`：
   - 声明先写「关键词检索」；
   - `queryMaxChars=80`、`defaultResultItems=5`；
   - 删 `rankSections` / `splitQueryTerms` / `countOccurrences` / `scannedPostLimit` / `queryTermMaxCount`；
   - `searchArticleSnippets` 调 `retrieveChunks`；`executeSearchArticleSnippets` 处理错误边界；
   - 指纹保持 `search_article_snippets|{"limit":…,"query":…}`。
7. `registry.ts` 加 `rag`；`loopDriver.ts` 传 `{ reader: prisma, rag: prisma, ... }`。
8. 后台文章路由：
   - PATCH：把 `existing` 的 select 扩到 `title/content/published`，**用值比较**判断是否真的变了（不要只看字段是否出现——编辑器可能重复提交相同内容）；
   - 变了 → 同一 `prisma.$transaction`：`article.update` 清块 + `ragIndexBuildHash: null` + `deleteFtsByArticle`；仅 `nextPublished=true` 时 `after(() => reindexArticle(id))`；
   - POST 已发布 → `after(...)`；
   - 取消发布 → 清块 + 清 FTS + 清 hash；
   - 草稿 `draftContent` / 标签 / slug 不触发。
9. 手工验收；删除旧代码。

**验收**：

- `pnpm lint`、`pnpm exec tsc --noEmit`；
- dev server 问一个跨文章问题：模型调 `search_article_snippets` → 返回小节（含文章 id）→ `read_other_article_section` 读全；
- 1 token 查询能返回单命中；2 token 查询只命中 1 个的块**不返回**；3+ token 查询只命中 1 个的块**不返回**；
- `chunk_fts` 查询命中块，不再加载全量 `ArticleChunk`；
- 自动保存草稿：不触发重建；点「更新发布」：触发；
- 取消发布：块与 FTS 行删除、检索不到；
- 当前文章不出现在结果里；
- 同一 query + limit 的第 3 次调用仍被指纹拒绝；
- 全程 0 次 embedding API。

---

## 3. 阶段 2：向量 + 混合

**阶段交付**：向量通道 + 后台配置；`enabled: false` 可完全退回阶段 1。
**阶段门槛**：`rag.ts eval` 的 recall@5 / MRR 相比阶段 1 有提升；没有提升就关掉向量、保留阶段 1。

> **一次性预期**：阶段 2 会把索引签名从「无 model/dimensions」变成 `text-embedding-v4/1024`，`verify` 会报告全部文章不一致；跑一次 `reindex --changed` 即可。

### 3.1 里程碑：配置与 HTTP 客户端

**目标**：`rag.ts check` 可跑；配置校验、加解密、错误分类可用；不写块。

**新增/修改文件**：

| 文件 | 内容 |
|---|---|
| `src/agent/rag/embedding/modelCatalog.ts` | 模型 → 维度表、默认 `baseUrl` |
| `src/agent/rag/embedding/config.ts` | 读取 `Setting`、校验、`openModelKey` |
| `src/agent/rag/embedding/dashscopeClient.ts` | `createDashScopeClient` |
| `scripts/rag.ts` | 加 `check` |

**实现顺序**：

1. `modelCatalog.ts`：v4 = `2048/1536/1024/768/512/256/128/64`；v3 = `1024/768/512/256/128/64`；默认 v4 + 1024。
2. `config.ts`：`Setting` 键 `ask_rag_embedding`；只做读取、校验与 `openModelKey`；不写配置、不生成掩码。
3. `dashscopeClient.ts`：fetch、8s/3s 超时参数、429/5xx 重试一次、响应按 `index` 排序、校验条数与维度、错误分类。
4. `scripts/rag.ts check`：读配置、解密、调一句测试文本、打印模型/维度/耗时。

**验收**：

- `pnpm exec tsx scripts/rag.ts check` 返回 1024 维（需要真实 Key）；
- 非法 model / 维度 → 拒绝；
- 401 / host / timeout / bad_response 四类区分；
- 日志无 Key。

**提交边界**：配置、客户端、check；不写块、不改检索。

---

### 3.2 里程碑：向量化与缓存写入

**目标**：`reindex --all` 写向量；缓存命中只补链接；失败留 null，不影响关键词通道。

**新增/修改文件**：

| 文件 | 动作 |
|---|---|
| `src/agent/rag/embedding/input.ts` | 模板与 `buildEmbeddingInput` |
| `src/agent/rag/embedding/signature.ts` | `computeEmbeddingSignature` / `computeEmbeddingHash` |
| `src/agent/rag/embedding/embedder.ts` | 批次划分与调用 |
| `src/agent/rag/embedding/embedChunks.ts` | 缓存命中、upsert、回填链接 |
| `src/agent/rag/indexing/indexArticle.ts` | 写完块后接向量化 |
| `src/agent/rag/indexing/fillMissingEmbeddings.ts` | 只补 null 链接 |
| `src/agent/rag/indexing/signature.ts` | 把 embedding 签名纳入索引签名 |
| `scripts/rag.ts` | `fill-missing`、`cache --prune` |

**实现顺序**：

1. `input.ts`：`《title》\nheadingPath\ntext`；模板常量导出。
2. `signature.ts`：`sha256(JSON.stringify({template, model, dimensions, kind}))`。
3. `embedChunks.ts`：算 hash → `findMany` 命中 → 只 embed 未命中 → `upsert` → 回填 `embeddingHash`（条件 `id + embeddingHash IS NULL`）。
4. `embedder.ts`：按「估算 token = 字符数 × 1.2」和 10 条/批；超过 28,000 切批；调用客户端。
5. `indexArticle.ts`：块写入成功后调用 `embedChunks`；失败只 log，不回滚块。
6. `fillMissingEmbeddings.ts`：找 `embeddingHash IS NULL` 的块，重算输入/hash，先查缓存；命中只补链接，未命中才 embed。
7. `signature.ts`：把 `computeEmbeddingSignature` 的输入纳入 `indexSignature`（触发一次性重建）。
8. `scripts/rag.ts`：`fill-missing`、`cache --prune`（只删无引用且 >30 天）。

**验收**：

- `reindex --all` 后 `stats`：已向量化块数 = 块数；
- 再跑一次：**0 次 API**；
- 只改一节：只有改动块调 API；
- 断网/错 Key：块写入、关键词可用、`embeddingHash` null、发布不失败；
- 401：一次中止，不逐块重试；
- 手工把几个 `embeddingHash` 置 null（缓存行保留）→ `fill-missing` 0 次 API。

**提交边界**：向量化与缓存；不改检索排序。

---

### 3.3 里程碑：向量检索与融合接线

**目标**：混合检索可用；向量不可用自动退纯关键词（FTS5）；阈值/权重可调。

**新增/修改文件**：

| 文件 | 动作 |
|---|---|
| `src/agent/rag/embedding/providerHealth.ts` | 冷却 Map |
| `src/agent/rag/retrieval/vector.ts` | 余弦 + `VectorIndex` + 暴力实现 |
| `src/agent/rag/retrieval/loadChunks.ts` | 加载 `TextEmbedding`、解码 Float32、过滤 model/dims |
| `src/agent/rag/retrieval/retrieveChunks.ts` | 两路召回 + 阈值 + 融合 |
| `src/agent/rag/embedding/config.ts` | `minVectorSimilarity` + 融合/MMR 权重 |
| `src/agent/tool/searchArticleSnippets.ts` | 声明改「语义 + 关键词」；脚注补降级 |
| `scripts/rag.ts` | 加 `eval` |

**实现顺序**：

1. `providerHealth.ts`：401/403 → 5 分钟；429 → 30 秒。
2. `vector.ts`：`cosineSimilarity`；`decodeVector` 复制对齐；`bruteForceVectorIndex`。
3. `loadChunks.ts`：按 `embeddingHash` 批量查 `TextEmbedding`；过滤 `model/dimensions`；没有向量的块不进向量通道，但仍可由 FTS5 关键词通道召回。
4. `config.ts`：`minVectorSimilarity`、`vectorWeight` / `keywordWeight`、`mmrRelevanceWeight` / `mmrDiversityWeight`；`retrieveChunks.ts` 查询向量（3s、不重试）→ 阈值 → top 15；关键词走 `keywordIndex` 的 top 15；`fuse` / `mmrSelect` 用配置权重；返回 `degraded`。
5. `searchArticleSnippets.ts`：声明与 usageGuide 更新；脚注区分「未启用 / 暂不可用」。
6. `scripts/rag.ts eval`：固定查询集，打印两路原始分数与 top-5。

**验收**：

- eval 相比阶段 1 有提升；
- 站外问题在阈值下返回空；
- 坏 Key：3 秒内退纯关键词；连续失败命中冷却；
- 维度不匹配：向量被过滤，纯关键词；
- 同一 query 结果确定；
- 关闭 `enabled`：行为退回阶段 1。

---

### 3.4 里程碑：后台配置入口（阶段交付）

**目标**：管理员可保存配置、测试连接、重建待索引；Key 只显示掩码。

**新增/修改文件**：

| 文件 | 内容 |
|---|---|
| `src/agent/rag/embedding/adminConfig.ts` | 增加 `saveRagEmbeddingConfig` / `toRagEmbeddingAdminView` |
| `src/app/api/admin/ask/embedding/route.ts` | GET / PUT |
| `src/app/api/admin/ask/embedding/check/route.ts` | POST 测试连接 |
| `src/app/api/admin/ask/embedding/reindex/route.ts` | POST 提交全量重建 |
| `AskAdminManager/EmbeddingSettingsCard/index.tsx` | 卡片 |
| `AskAdminManager/EmbeddingSettingsCard/index.module.css` | 样式 |
| `AskAdminManager/index.tsx` | 挂载卡片 |

**实现顺序**：

1. GET：返回配置（掩码）+ 统计（块数/已向量化/待向量化/待重建）。
2. PUT：校验；Key 空不改；模型/维度变化返回 `requiresFullReindex=true`。
3. check：解密 + 测试调用；分类错误；5 秒超时。
4. reindex：提交 `reindexAll` + `fillMissingEmbeddings`；`after()` 执行。
5. 卡片：状态、编辑弹层、测试、重建；用 `ui/Select.tsx`；客户端只 fetch。
6. `index.tsx` 挂载。

**验收**：

- 保存/测试/重建通过；
- `apiKey` 空 = 不改；非法维度 400；换模型/维度 `requiresFullReindex=true`，卡片提示重建；
- 重建接口立即返回、`after()` 执行；
- **未启用语义检索时重建**：向量化整段跳过，任务阶段是 `embedding-skipped`，卡片显示「未启用语义检索，已跳过向量化」——不许显示成「重建完成」（2026-10-30 修：原先只看 `failedChunks`，跳过的任务也被标成 done）；
- 非管理员四个接口 403；
- 卡片不 import 服务端模块。

---

## 4. 阶段 3：运维收口

**阶段交付**：能重建、能补向量、能换模型、能轮换 Key、能回滚，文档齐全。

### 4.1 里程碑：签名与重建运维命令

**目标**：改规则后能机械地发现并只重建不一致文章；缓存可清理。

**文件**：`scripts/rag.ts`（verify / reindex --changed / ensure-fts / drop-fts / cache --prune）、`indexing/signature.ts` 收口。

**验收**：

- 改切块常量/停用词/FTS 配置 → `verify` 报告全部文章；`reindex --changed` 只重建这些；
- 只改注释/格式化 → `verify` 报告 0 篇；
- 手工删 `chunk_fts` 一行 → `verify` 报告该文章 FTS 不一致；`reindex --all` 能补回；
- `cache --prune` 不删仍被引用的行；
- 全程不手改版本号。

### 4.2 里程碑：密钥轮换与后台状态

**目标**：`ASK_MODEL_SECRET` 轮换包含 RAG 密文；后台能看到完整状态。

**文件**：`scripts/model-keys.ts`、后台卡片状态、`providerHealth` 收口。

**验收**：

- `check` / `prepare` / `reseal` / `finish` 四阶段都处理 `ask_rag_embedding`；
- 轮换后 `rag.ts check` 通过，**不需要重建**；
- 后台只显示分类错误，不显示上游原始报文。

### 4.3 里程碑：文档、回填与回滚（阶段交付）

**目标**：首次部署/换模型/改规则/轮换/恢复/回滚都有可执行步骤。

**文件**：本文、`12-站内检索RAG方案.md`、本目录 `index.md`、`AGENTS.md`；seed 说明；删除临时验证脚本与旧 `rankSections` 残留。

**运维手册**：

首次部署（无 embedding Key）：

1. 应用迁移：`pnpm prisma migrate deploy`（本地开发用 `migrate dev`）。
2. 建 FTS：`pnpm exec tsx scripts/rag.ts ensure-fts`。
3. 建块索引：`pnpm exec tsx scripts/rag.ts reindex --all`（不配 Key 时只建块 + FTS，不写向量）。
4. 校验：`pnpm exec tsx scripts/rag.ts stats` 与 `verify`。
5. 此时 `search_article_snippets` 只走 FTS5；未启用语义是预期行为。

`pnpm prisma db seed` 只写文章，不建 RAG 索引；seed 后要跑一次 `reindex --all`。

配置 Key：

1. 后台「站内检索 · 向量通道」保存 Key、模型、维度，点「测试连接」。
2. `pnpm exec tsx scripts/rag.ts reindex --all`（或后台重建）。
3. `stats` 确认 `missingEmbedding = 0`，`verify` 确认一致；`eval` 看相关性。

换模型 / 换维度：

1. 后台保存；`requiresFullReindex=true` 时按提示重建。
2. `rag.ts reindex --all`，再 `stats` / `verify`。
3. 不需要手工改 `embeddingHash` 或 `ragIndexBuildHash`。

改切块 / 切词 / FTS 规则：

1. `rag.ts verify`，预期所有受影响文章 hash 不一致。
2. `rag.ts reindex --changed` 只重建不一致文章。
3. `stats` + `verify` 收口；向量缓存按内容寻址，文本没变不会重复调 API。

轮换 `ASK_MODEL_SECRET`：

1. 优先 `pnpm model-keys:rotate`；需要零停机时按 `prepare → 重起 → reseal → finish`。
2. 四阶段已覆盖 `ask_rag_embedding`，轮换后 `rag.ts check` 通过即可。
3. **不需要重建索引**：换的是密文，不是向量输入、模型或维度。

回滚：

| 层级 | 动作 | 结果 |
|---|---|---|
| 最快 | 后台关闭 `enabled` | 查询退纯关键词；块与向量保留 |
| 次快 | 回滚代码到阶段 1 | 仍读 `chunk_fts`，不要 drop；向量表被忽略 |
| 最彻底 | 恢复数据库备份 | 停 dev server → 恢复 `dev.db` → `ensure-fts` → `reindex --all` |

- `chunk_fts` 是派生表，删除/残留都不影响 `ArticleChunk` 真源；需要时 `ensure-fts` 重建。
- 生成下一笔 Prisma migration 前先 `rag.ts drop-fts`，迁移后再 `ensure-fts`。
- 无引用的旧向量可 `rag.ts cache --prune`；仍被块引用的行不会删。

**验收**：

- 无 Key 新环境 → 纯关键词（FTS5）；
- 配 Key → `reindex --all` → `stats`；
- 关 `enabled` → 回纯关键词；
- 回滚到 RAG 前代码：新表残留无害、旧代码不读；回阶段 1 则保留 `chunk_fts`；
- 文档与代码一致；旧代码/验证脚本已删除。

---

## 5. 全局验收矩阵

| 场景 | 命令 / 操作 | 期望 |
|---|---|---|
| 类型与规范 | `pnpm lint` + `pnpm exec tsc --noEmit` | 绿 |
| 切词/切块规则 | `verify` + `reindex --changed` | 规则变化被发现；固定样本已进签名，临时探针已删除 |
| 索引 | `rag.ts reindex --all` + `stats` | 块数 >0、FTS 行数 = 块数、待重建 0 |
| FTS 建表 | `rag.ts ensure-fts` 跑两次；`MATCH '"部署"'` | 幂等；能命中块 |
| FTS 同步 | 取消发布 / 删除文章 | `chunk_fts` 对应行删除 |
| 覆盖下界 | 1 / 2 / 3+ token 查询 | 1 token 可单命中；2+ token 只命中 1 个不返回 |
| 缓存复用 | 再跑 `reindex --all` | 0 次 API |
| 补链接 | `rag.ts fill-missing` | 缓存命中 0 次 API |
| 签名 | 改常量 → `verify` → `reindex --changed` | 只重建不一致文章 |
| 查询降级 | 坏 Key / 断网 | 3 秒内退纯关键词，脚注说明 |
| 冷却 | 连续失败 | 401/403 5 分钟；429 30 秒 |
| 发布触发 | 更新发布 / 草稿保存 / 取消发布 | 触发 / 不触发 / 删块 |
| 后台 | 保存、测试、重建 | 掩码、校验、`after()` |
| 轮换 | `model-keys.ts` 四阶段 | `check` 通过，不需要重建 |
| 回滚 | 关 `enabled` / 回 RAG 前代码 | 回纯关键词 / 新表残留无害；回阶段 1 保留 `chunk_fts` |

---

## 6. 回滚与开关

| 层级 | 动作 | 影响 |
|---|---|---|
| 最快 | 后台 `enabled: false` | 查询退纯关键词；块与向量保留 |
| 次快 | 回滚代码到阶段 1 | 仍走纯关键词检索；仍读 `chunk_fts`，不要 drop；向量表被忽略 |
| 最彻底 | 回滚迁移 | 删表/列；需要备份；索引可重建 |

**不自动做的事**：启动不自动重建、seed 不自动建索引、发版不自动全量重建。

---

## 7. 不做的事（本期边界）

- 不引入 `sqlite-vec` / 独立向量库；FTS5 只作为 SQLite 内置关键词索引使用；
- 不上重排器、查询改写、多跳、HyDE；
- 不做引用角标/原文定位 UI；
- 不做同义词词典、英文词干化；
- 不改 `read_other_article_section` / `read_current_article_section` 行为；
- 不改 `AGENT_TOOL_ENTRIES` 顺序；
- 不新增环境变量、不新增依赖。

---

## 8. 阶段风险对应

| 阶段 | 主要风险 | 闸门 |
|---|---|---|
| 1 | 切词/切块不对，关键词结果不可用 | 真实问题抽样；不通过不进阶段 2 |
| 1 | FTS5 未启用 / bootstrap 未跑 / 分词口径不一致 | 干净库 `ensure-fts` + `MATCH` 验收；token 样本；`verify`；生成下一笔迁移前 `drop-fts` |
| 2 | 向量没有带来提升；外部 API 不稳定 | eval；没有提升就 `enabled: false` |
| 3 | 忘记重建、轮换漏项、回滚不可走 | `verify`、四阶段轮换、干净环境 runbook |
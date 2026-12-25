# 12 · 站内检索 RAG 化方案（`search_article_snippets` v2）

> **状态**：✅ **方案已定（2026-10-20）；1.1~2.4 已实现（2026-10-28）；3.1~3.3 已验收/文档收口**。关键词通道走 A 方案（FTS5 候选 + `bm25()` + 2-token 下界），向量通道走 1024 维余弦 + 融合 + MMR；旧 `LIKE` / `rankSections` 已删除。
> **2026-10-21 调整**：原方案是 JS 遍历全部块算 BM25；生产不能接受全量扫描，改为 FTS5 候选 + `bm25()` + 回表 2-token 下界。取舍与已知边界见 §6.2。
> **实施方案**：[`13-站内检索RAG实施方案.md`](13-站内检索RAG实施方案.md) —— 三阶段、11 个可 review 里程碑；按文件 / 接口 / 验收展开。本文回答「为什么」，13 回答「按什么顺序做」。
> **取代对象**：早期检索算法（SQL `LIKE` 粗筛 + JS 字面量计数）。
> **实施位置**：`src/agent/rag/`（新）+ `src/agent/tool/searchArticleSnippets.ts`（改）+ `prisma/schema.prisma`（三张表 / 一列）+ `chunk_fts`（FTS5 虚拟表，raw SQL migration / bootstrap）+ 后台配置入口。
> **一句话**：把「关键词子串匹配 → 截片段」换成「小节切块 + FTS5 BM25 候选 + 向量 + 归一化 + MMR」，并在**发布时**增量建索引、在**查询时**只算查询向量；关键词不再全量扫描 chunk。

---

## 0. 结论先行（需要你拍板的都在这里）

| 编号 | 决策 | 结论 | 理由（证据在对应小节） |
|---|---|---|---|
| D1 | 分块单位 | 按 `splitMarkdownSections` 的小节切；**超过 1200 字符的再按段落切**，围栏代码块不可切 | 现网最大小节 5,642 字符（§1.2） |
| D2 | 向量模型 / 维度 | `text-embedding-v4`，**1024 维**（默认值）；模型与维度都进配置 | v4 与 v3 同价，但批量上限更高、检索更好；128 维省不下任何有意义的资源（§10），却丢语义 |
| D3 | 向量检索执行位置 | **本期不上 `sqlite-vec`**，向量通道仍用 JS 暴力余弦；接口留 `VectorIndex` 缝，语料过 2 万块再换 | 关键词已改 FTS5 候选，不再全扫；向量全扫是剩余的成本边界（§10、§14.6） |
| D4 | 中文切词 | `Intl.Segmenter` 的词典词直接用；**二元组只补它切不出的连续单字段（下称「未识别段」）**；跨词边界的二元组不产出 | `前缀缓存` 被切成 `前/缀/缓/存`（§1.3 实测）；全量二元组会造出 `存怎/么实` 这类跨词废词，实测把错误文档顶到第一（§5.2） |
| D5 | 关键词检索 | **FTS5 候选召回 + FTS5 `bm25()` 排序**；写入前用我们的 `tokenize`，空格连接后交给 `unicode61`；查询后在候选上做 **2-token 下界**（1 token 查询除外） | 生产不能全量扫描；A 方案不维护 N/df/avgdl（§6.2） |
| D6 | 融合 | 两路各取 `limit × 3`；各自 **min-max 归一化到 0~1**；`0.7 × 向量 + 0.3 × 关键词`；关键词分数用 `-bm25()` 转成正分 | 你给的比例；FTS5 分数尺度与旧 JS BM25 不同，权重需 eval 校准 |
| D7 | 去重 | MMR：`0.7 × 相关度 − 0.3 × 最大 Jaccard`；Jaccard **只算正文 token**，不算标题/小节名 | 标题 token 每块都有，会把同篇不同节误判成重复 |
| D8 | 结果数量 | 默认 **5**、上限 5；每块片段 400 字符；总载荷仍 ≤ 3000 字符 | 你定的 5 条 |
| D9 | **相似度下限（你的方案没提）** | 原始余弦低于 `minVectorSimilarity` 的向量命中**在归一化之前丢掉**；两路都空 → 明确回「站内没有」 | 稠密向量对**任何**查询都会给最近邻，不设阈值等于永远「搜到了」 |
| D10 | **同节数量上限（你的方案没提）** | 同一 `(articleId, sectionIndex)` 最多入选 2 块 | 5,642 字符的大节会被切成 5 块，否则 5 条结果可能全来自这一节 |
| D11 | **当前文章是否排除** | 文章页会话里**排除当前文章**（控制台无当前文章时不排除）；A 只做**结果层排除**，FTS5 的 N/df/avgdl 仍包含当前文章 | 工具声明写的是「本站**其它**文章」；当前文章已有 `read_current_article_section`，重复召回只会挤掉别的文章；统计偏差见 §6.2 |
| D12 | **按哪个标题层级切** | **H1 / H2 / H3 都算小节边界，扁平切；H4 及以下不算**；另外为每节记一条标题路径（面包屑） | 现成口径 `SECTION_HEADING_LEVELS = [1,2,3]`，与 `read_other_article_section` / 划词浮钮同源；只按 H2 会丢 H3 归属，只按 H3 会丢没有子标题的 H2 章节（§5.1） |

---

## 1. 现状与实测证据

### 1.1 现在怎么检索

`src/agent/tool/searchArticleSnippets.ts`：

1. `parseSearchArticleSnippetsArguments` 校验 `query`（2~80 字）与 `limit`（1~5）。
2. `splitQueryTerms` 按空白切词，最多 3 段；中文没有空白 ⇒ **整串一个词**。
3. Prisma `article.findMany({ where: { published: true, OR: [{title contains}, {content contains}] }, take: 8 })` 粗筛。
4. `rankSections` 对每篇文章的每个小节数关键词出现次数，按「命中次数 → 标题命中 → 更新时间」排序，取 `limit` 条。
5. `clipTextAroundAnchor` 围绕第一个命中的词开 400 字符窗口。

**问题不是实现得糙，而是信号只有「字面出现」**：同义改写、跨语言、问句与正文措辞不一致时，一条都召不回来；而 `take: 8` 又把候选限制在最近更新的 8 篇。

### 1.2 语料规模（`prisma/dev.db` 实测，2026-10-21）

| 指标 | 数值 |
|---|---|
| 文章总数 / 已发布 | 18 / 8 |
| 已发布正文字符总数 | 32,628 |
| 平均正文长度 | 4,078 字符 |
| 最大一篇 | `draft-mvi4wisc`，16,879 字符 / 15 块 |
| 次大一篇 | `agent-harness-sse`，14,594 字符 / 17 个小节 |
| 该篇小节长度 | 最大 5,642、中位数 324、最小 58 |

结论：**「按小节切」本身不够** —— 最大小节 5,642 字符，必须二次切分；最小 58 字符，不必合并（标题本身就提供了语境，见 §5.1）。

### 1.3 `Intl.Segmenter` 的中文切词实测

```text
"部署事故"          → ["部署","事故"]                    ✅ 符合预期
"前缀缓存怎么实现"  → ["前","缀","缓","存","怎么","实现"]  ❌ 领域词被拆成单字
"Rust 重写部署事故" → ["Rust","重","写","部署","事故"]     ❌「重写」被拆开
```

`Intl.Segmenter('zh', { granularity: 'word' })` 走的是 ICU 词典；词典里没有「前缀缓存」「重写」这类组合词时，会退化到**单字**。单字进 BM25 会有两个后果：

1. 「的 / 是 / 在」这类高频单字 df 极高、idf 极低，几乎不贡献分数；
2. 「前 / 缀 / 缓 / 存」各自匹配，**precision 明显下降**，任何含这些字的小节都会被召回。

⇒ **D4：词典词直接用，二元组只在「词典切不出的连续单字段」里补。** 不能把整段中文无差别展开成二元组——`前缀缓存怎么实现` 会产出跨词的 `存怎`、`么实`，实测中 `么实` 把一篇无关文档顶到了第一（§5.2 有对照实验）。具体规则见 §5.2。

---

## 2. 目标与非目标

### 目标

- 检索信号从「字面出现」升级为「语义 + 字面」混合。
- 建索引只发生在**发布 / 更新发布**，草稿编辑不触发、不花 API。
- 相同文本**只向量化一次**（内容哈希缓存），重复发布不重复付费。
- 向量通道不可用（没配 Key、超时、限额）时**自动退化为纯关键词检索**，工具不报错。
- 关键词通道不再全量扫描 chunk：FTS5 倒排召回，只在候选上做覆盖过滤。
- 检索结果仍只给「哪篇哪一节 + 片段」，完整正文继续走 `read_other_article_section` —— 不把 3000 字符预算一次性塞满。
- 草稿 `draftContent` **永不进索引、永不进检索**。

### 非目标（本期不做）

- `sqlite-vec` / 独立向量库。
- FTS5 自定义 tokenizer（C 扩展）：改用「预切词 + `unicode61` 空格切分」，不写原生扩展。
- 重排器（reranker）、查询改写、多跳检索、HyDE。
- 引用角标 / 原文定位 UI。
- 同义词词典、英文词干化（交给向量通道）。
- 改 `read_other_article_section` / `read_current_article_section` 的行为。

---

## 3. 总体数据流

```mermaid
flowchart TB
    subgraph 发布时
        A[后台保存/更新发布] --> B{title/content/published 变了?}
        B -- 否 --> Z[结束]
        B -- 是 --> C[同一事务: 清 ragIndexBuildHash + 删旧块 + 删旧 FTS 行]
        C --> D[after 回调: reindexArticle]
        D --> E[切块 + tokenize + 逐块内容哈希]
        E --> W[同一事务: 写块 + 写 chunk_fts]
        W --> F{TextEmbedding 命中?}
        F -- 是 --> G[直接复用向量]
        F -- 否 --> H[批量调 embedding API]
        H --> I[写缓存 + 回填 embeddingHash]
        G --> J[写 ragIndexBuildHash]
        I --> J
    end

    subgraph 查询时
        Q[search_article_snippets query] --> T[切词: Segmenter + CJK 二元组]
        Q --> V[查询向量]
        T --> BM[FTS5 候选召回 + bm25 → top 50]
        BM --> CF[覆盖下界过滤 → top 15]
        V --> VC[余弦全量打分 → top 15]
        CF --> N[各自 min-max 归一化]
        VC --> N
        N --> FUSE[0.7 向量 + 0.3 关键词]
        FUSE --> MMR[MMR 选出 5 条 + 同节上限 2]
        MMR --> OUT[标题 + 小节名 + 片段]
    end
```

**单一真源**：正文与 `ArticleChunk` 是真相；`chunk_fts` 是从 `ArticleChunk` 派生的关键词索引，可随时重建。`TextEmbedding` 是内容寻址的向量缓存。没有第二份内存索引必须与库保持一致；内存缓存只是读加速，可用版本号随时作废（§6.1）。

---

## 4. 数据模型

### 4.1 Prisma schema（新增）

```prisma
model Article {
  // …既有字段不动…
  /// 该文章当前块检索数据的构建指纹；null = 待重建。判据见 §5.4
  ragIndexBuildHash String?
  chunks         ArticleChunk[]
}

/// 一篇文章的一个检索块：小节，或超长小节按段落切出的子块
model ArticleChunk {
  id            String   @id @default(cuid())
  articleId     String
  article       Article  @relation(fields: [articleId], references: [id], onDelete: Cascade)
  /// 文档顺序：稳定排序、调试与后续邻近扩展都用它
  ordinal       Int
  /// 小节在文章中的序号（从 0 开始）：同节上限与「这一节被切成几块」按它判定
  sectionIndex  Int
  /// 小节名（文首为 LEAD_SECTION_LABEL）；同一小节被切成多块时**重复**
  heading       String
  /// 标题路径（面包屑，如「二、模型输出 > 2.2 JSON 碎片」）；只进向量与词频，不展示
  headingPath   String
  /// 块正文（不含标题行）
  text          String
  /// 建库时算好的词频（键 = token，值 = 次数），覆盖「标题 + 小节名 + 正文」
  termFrequency Json
  /// 上面那张表的 token 总数，BM25 的长度归一化用它
  tokenCount    Int
  /// 指向 TextEmbedding；null = 尚未向量化（关键词通道照常可用）
  embeddingHash String?
  embedding     TextEmbedding? @relation(fields: [embeddingHash], references: [hash], onDelete: SetNull)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@unique([articleId, ordinal])
  @@index([articleId])
}

/// 一段唯一文本的向量：**内容寻址**，多个块可共享同一行；删文章不删这行
model TextEmbedding {
  /// sha256("<模型>|<维度>|<text_type>|<文本>") 的十六进制
  hash       String   @id
  model      String
  dimensions Int
  /// Float32 小端；读取时按 §6.1 的注意点转换
  vector     Bytes
  createdAt  DateTime @default(now())
  chunks     ArticleChunk[]
}
```

### 4.1.1 FTS5 虚拟表（不进 Prisma schema）

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
  tokens,
  chunkId UNINDEXED,
  articleId UNINDEXED,
  tokenize = "unicode61 remove_diacritics 0"
);

-- 兜底：任何路径删掉 ArticleChunk，都同步删 FTS 行
CREATE TRIGGER IF NOT EXISTS article_chunk_ad
AFTER DELETE ON ArticleChunk BEGIN
  DELETE FROM chunk_fts WHERE chunkId = old.id;
END;

-- 只给排查用：把 FTS 行、文章标题和块顺序拼成可读视图
CREATE VIEW chunk_fts_readable AS
SELECT
  fts.rowid,
  article.title AS articleTitle,
  article.slug,
  chunk.ordinal,
  chunk.heading,
  fts.chunkId,
  fts.articleId,
  fts.tokens
FROM chunk_fts AS fts
JOIN Article AS article ON article.id = fts.articleId
JOIN ArticleChunk AS chunk ON chunk.id = fts.chunkId;
```

- `tokens` = `tokenize(title + "\n" + headingPath + "\n" + text).join(' ')`。写入前已经由我们的 `tokenize` 切好；`unicode61` 只负责按空格切分，**词边界不由它决定**。
- `remove_diacritics 0` 是为了和我们的 `tokenize`（NFKC + 小写，不主动去变音符号）对齐；如果 token 里出现 `-` / `_`，再给 `unicode61` 加 `tokenchars '-_'`，或者保证 token 只含字母/数字/汉字。
- `chunkId` / `articleId` 用 `UNINDEXED`：不参与 `MATCH`，但能 `SELECT` 回来做回表和过滤。
- 这是一张**普通 FTS5 表**，不是 contentless：需要读回 `chunkId` / `articleId`，contentless 的 `UNINDEXED` 列不保存值。
- `chunk_fts` 只写**已发布且已建索引**的块；取消发布 / 删除文章时删行。它不参与 `draftContent`，也不会把草稿带进检索。
- `chunk_fts` 是 `ArticleChunk` 的派生索引，不是真源；丢了、坏了都能从 `ArticleChunk` 重建。`verify` 要同时检查块数与 token 串。
- 虚拟表不进 `schema.prisma`，也不放进 Prisma migration：`prisma migrate dev` 会把 FTS 表与 shadow tables 当 drift，想 drop。`chunk_fts` 与触发器由 `ensureRagFtsSchema()`（`rag.ts ensure-fts`）幂等创建。
- 生成下一笔 Prisma migration 前先跑 `rag.ts drop-fts`，迁移完再 `ensure-fts`；否则 `migrate dev` 的 drift 检查会看到 FTS 表。

### 4.2 为什么是这三张表 + 一张 FTS5 表，而不是把向量直接放块里

- 缓存必须**跨文章共享**：同一段正文出现在两篇文章里时只付一次钱；删文章也不该让缓存失效。
- 块只存 `embeddingHash`，向量只有一份；缓存行带 `model` / `dimensions`，换模型后可以**按行过滤**，不会把两个向量空间的数拿去做余弦。
- `Bytes` 在 SQLite 里就是 BLOB，Prisma 不需要额外扩展。
- `chunk_fts` 是关键词通道的派生索引；它不替代 `ArticleChunk.termFrequency`——覆盖下界仍用 `termFrequency` 数命中 token。

### 4.3 迁移

```bash
# 先停 dev server（SQLite 单写者，见 AGENTS.md 高压线）
pnpm prisma migrate dev --name add_rag_chunks
pnpm prisma generate
pnpm exec tsx scripts/rag.ts ensure-fts
```

新表是纯增量，不改既有列；`Article.ragIndexBuildHash` 为 null 即「所有存量文章待建索引」，由 §11 的脚本回填。验收时要额外确认：

- 干净库跑完迁移 + `ensure-fts` 后 `chunk_fts` 存在；
- `chunk_fts` 不在 migration 里，所以 `migrate dev` 不会生成 drop 它的迁移；生成下一笔迁移前先 `rag.ts drop-fts`。

---

## 5. 索引流水线

### 5.1 切块规则（`src/agent/rag/chunking/chunkSection.ts`）

输入：`title`、`content`（**只传已发布的 `content`**，绝不传 `draftContent`）。

#### 为什么第一层按小节切

- 作者已经用 Markdown 标题写好了语义边界，不需要我们再猜。
- `splitMarkdownSections` 与 `read_other_article_section` / `read_current_article_section` 同口径，**小节名能直接交给 `read_other_article_section` 读全**。
- 检索结果要能回指：「哪篇文章、哪一节」。固定长度滑窗会在一句话中间切断，引用不准。

#### 但小节长度极不均匀（实测）

以 `agent-harness-sse`（14,594 字符 / 17 个小节）为例：

| 指标 | 数值 |
|---|---|
| 最长小节 | 5,642 字符 |
| 中位数 | 324 字符 |
| 最短小节 | 58 字符 |

⇒ 只按小节切不够：5,642 字符的小节只给一个向量，会被稀释成一个「什么都像」的平均值；片段也只能覆盖开头 400 字符。**所以要两层切：先小节，再在小节内部切「块」。**

#### 按哪个层级切：H1 / H2 / H3 都算，H4 不算

项目已经有唯一口径：`SECTION_HEADING_LEVELS = [1, 2, 3]`（`src/agent/context/sectionHeading.ts`），`splitMarkdownSections` 由它派生；`read_other_article_section`、`read_current_article_section`、划词浮钮都用同一份。**RAG 直接复用它，不另开一套。**

为什么不能只挑一个层级：

| 只按 | 后果 |
|---|---|
| H1 | 本站多数文章只有一个 H1 标题，整篇会变成一个块；H2 / H3 的归属全丢 |
| H2 | `agent-harness-sse` 的「二、模型的流式输出长什么样」一章合计 10,727 字符，切成 9 块都挂 H2；`2.2` / `2.3` 的 H3 归属丢失，`read_other_article_section` 也点不到 |
| H3 | 「四、多家提供商的差别」「五、工具审批不需要 WebSocket」「小结」这些 H2 下面直接有正文、没有 H3，会被并进前一节 |

所以：**H1 / H2 / H3 都是边界，扁平切；H4 及以下并入当前小节**（四级标题多是段落级强调，当边界会把一节切得太碎）。

#### 面包屑：补回 H2 / H3 的父子关系

扁平切之后，H3 是 H2 的**兄弟**，不是子节点。所以要为每节记一条 `headingPath`：

- 用一个按 `level` 维护的栈：遇到新小节时，弹掉栈里 `level >= 当前 level` 的项，再把当前标题入栈；栈内标题用 ` > ` 连接。
- 例：`二、模型的流式输出长什么样 > 2.2 工具调用的 JSON 碎片`。
- 文首：`文首`。
- 若 H1 文本与 `Article.title` 相同（本站多数文章如此），组合向量文本时去掉重复的那一段。

用途：

- **向量输入与 BM25 词频用 `headingPath`**：补回父级语境，短 H3（如「1.1 协议格式」）也能匹配到「SSE」这类父级词。
- **展示只用叶子 `heading`，不用整条路径**。原因很硬：`resolveSectionTarget` 有一条「查询串包含某个标题」的兜底；模型若把整条面包屑原样传给 `read_other_article_section`，它会先命中文档顺序在前的 **H2**，读到错误小节。展示叶子标题，模型抄过去就是对的。

#### 为什么不直接输出一棵树

因为「树」和「切块结果」是两件事，混在一起会同时坏掉共享契约和检索粒度。

1. **共享 splitter 的输出是既有契约**：`read_other_article_section`、`read_current_article_section`、划词浮钮都按「标题名 → 一节」寻址，它们要的就是扁平列表。改成树，三个消费者都得先拍平，等于多一层没有收益的转换。
2. **扁平列表是树的无损序列化**：`level` + 文档顺序已经保留了全部层级信息，用栈可以在 O(n) 内还原父子关系。面包屑就是这个还原结果，不是「打补丁」。
3. **树节点必须回答一个扁平列表已经回答过的问题**：父节点的正文是否包含子节点？
   - 包含 → 就是重复（2.2 的 5,642 字同时属于 H2 和 H3）；
   - 不包含 → 父节点只是「标题 + 自己那段引言」，等价于扁平列表 + 父指针。
   扁平列表天然就是「每个标题拥有到下一个标题之前的那段正文」，区间互不重叠。
4. **检索单元是叶子切片，不是树**：块表本来就是扁平的；层级只以 `sectionIndex` / `headingPath` 的形式存在元数据里。存一棵树不会让检索更快，只会让写入与查询多一层遍历。
5. **实现上可以临时建树**：`chunking.ts` 内部完全可以用 `level` 建一棵临时树来生成面包屑（遍历完就丢），但**不改变共享 splitter 的返回形状，也不把树写进数据库**。这与文件系统的做法一样：磁盘上是树，`ls` 输出扁平列表，`/a/b/c` 这类路径串负责还原层级。

> 一句话：扁平列表没有丢层级，`level` 就是层级；面包屑是它的还原视图。真正需要树的地方（生成面包屑）可以在 chunker 内部临时建，不必改公共契约、也不必把树存进库。

#### 两层规则

**第一层：小节** —— `splitMarkdownSections(content)`。空小节**不建块，但仍要参与标题路径的栈**：`三、边说边做` 本身没有正文，可它的 H3 子节要靠它当父级；先跳过空小节再建路径，`3.1` 的面包屑就会挂错。

**第二层：小节内部切块**

1. 把小节正文拆成「块」：
   - 空行分隔的段落；
   - 围栏代码块（整段，作为一个块）；
   - 连续的 Markdown 表格行（`|` 开头）作为一个块。
2. **普通段落**按顺序累积，直到再加一段会超过 `chunkMaxChars = 1200`；当前累积结果成为一块。
3. **代码块 / 表格**按长度决定是否独立成块（“原子”指不会被 1,200 的累积逻辑切开，不等于一定独占一块）：
   - **代码块 > `chunkMinChars = 200`** → 独立成块；≤200 视为小片段，参与段落累积。实测 1.1 的 94 / 192 字符示例与 293 字符表格合成 1,005 字符一块；2.3 的 689 字符示例独立成块。
   - **表格 > `chunkMaxChars = 1200`** → 独立成块；≤1,200 参与段落累积，整表不会被切开。
   - 独立块 ≤ `atomicBlockMaxChars = 6000` → 整块成为一块；>6,000 → 先在**空行**处切，再退到**换行**处切，切成 ≤6,000 的若干块。
   - 为什么：代码块 >200 才是一个完整示例，更短的片段单独成块会让候选池塞满碎片；表格只要装得下就不该被切断，但没必要独占一块。
4. **小块合并**：同一个小节内，如果某块 < `chunkMinChars = 200`，并入相邻块（优先并入后一块；最后一块并入前一块）。避免出现 72 字符的碎片块。跨小节不合并。
5. **上界**：合并后单块不超过 `chunkHardMaxChars = 6500`（6,000 的原子块 + 200 的相邻碎片）；普通段落块仍在 1,200~1,400。

**图片不是独立块**：段落和表格里的 `![alt](url)` / `<img>` 换成 `[图片：alt]`（无 alt 用 `[图片]`），URL 不进入块文本、BM25 词频或向量输入；代码块里的图片语法是示例，原样保留。这样 CDN 路径不会变成检索词，alt 仍可被搜到。

#### 实测：为什么代码块不能按 1,200 切

`agent-harness-sse` 里有三个超过 1,200 字符的代码块。把每个按 1,200 切开，再用 §5.2 的 tokenizer 算相邻段的余弦：

| 代码块 | 字符数 | 行数 | 按 1,200 切成的段 | 相邻段 token 余弦 | 结论 |
|---|---|---|---|---|---|
| SSE 的 `data:` 示例 | 5,318 | 40（19 空行、0 注释） | 5 | 0.956 / 0.996 / 0.994 / 0.956 | 38 行只差 `arguments` 片段，**近重复，不该切** |
| JS 解析循环 | 1,783 | 49 | 2 | 0.371 | 一份完整示例（先 setup 后循环），**不该切** |
| JSON 示例 | 1,340 | 11 | 2 | 0.709 | 一份示例，**不该切** |

这就是「超长代码块可能只是一个实例、内部大量重复」的实证。**按 1,200 切代码块，等于把同一个示例向量化 5 次**：多花 5 倍 embedding 费用，候选池里还塞进 5 条几乎一样的结果，只能靠 MMR 和同节上限去救。

#### 每块存什么

| 字段 | 内容 |
|---|---|
| `sectionIndex` | 小节在文章中的序号（从 0 开始）；同节上限按它判定 |
| `ordinal` | 块在整篇文章中的顺序（从 0 开始）；稳定排序与调试 |
| `heading` | 叶子小节名（文首为 `LEAD_SECTION_LABEL`）；同一小节被切成多块时**重复**；展示与 `read_other_article_section` 都用它 |
| `headingPath` | 面包屑（如 `二、模型输出 > 2.2 JSON 碎片`）；只进向量与词频，不展示 |
| `text` | 块正文（不含标题行；图片语法已换成 `[图片]` / `[图片：alt]`） |
| `termFrequency` / `tokenCount` | 对「标题 + `headingPath` + 正文」切词后的词频与长度 |

**向量输入文本**（不落库，建索引时现拼）：

```text
《<文章标题>》
<标题路径>
<块正文>
```

标题与标题路径进向量、也进词频，解决「短小节没有足够语义」「短 H3 缺父级语境」和「标题即概念名」三类查询；**片段展示只用块正文与叶子小节名**，不重复标题路径。

#### 实测切块结果（`chunkMaxChars = 1200`、代码块原子上限 6,000、小块合并）

`agent-harness-sse` 的 16 个小节（15 个非空 + 1 个空）→ **17 块**，最长 5,642 字符（就是 2.2 的整段代码示例）：

| 小节 | 小节长度 | 块数 | 各块长度 |
|---|---|---|---|
| 2.2 工具调用的 JSON 碎片 | 5,642 | **1** | 5,642（代码示例整块保留） |
| 2.3 一个完整的解析循环 | 3,341 | **3** | 1,857, 808, 672 |
| 二、模型的流式输出长什么样 | 1,380 | 1 | 1,380（两张图片换成占位符后，说明文字并入 JSON 示例） |
| 其余 12 个小节 | 120~1,005 | 各 1 | — |

全站 8 篇已发布文章 → **40 块**。这个数量级支撑 §10 的「JS 暴力余弦足够」判断。

> 如果按 1,200 硬切代码块，大文章是 23 块、全站 31 块，其中 2.2 一节就占 5 条近重复结果。**保留代码块后块数更少、向量更少、结果更不重复。**

#### 块在表里怎么排、怎么存

块表是**每篇文章一张扁平的有序列表**，不是树，也不保存原来的小节列表。原始小节列表只是 `reindexArticle` 的中间值，用完就丢——它随时能从 `Article.content` 重新切出来。

每一行只有两种序号，含义不同：

| 字段 | 含义 | 取值范围 | 会不会有空号 |
|---|---|---|---|
| `ordinal` | **块**在整篇文章里的顺序 | `0 … 块数-1`，连续 | 不会 |
| `sectionIndex` | **小节**在扁平小节列表里的下标 | `0 … 小节数-1` | **会**：空小节占一个下标，但不产块 |

`agent-harness-sse` 的实际结果（17 块）：

| `ordinal` | `sectionIndex` | `heading` | `headingPath` | 字符数 |
|---|---|---|---|---|
| 0 | 0 | 文首 | 文首 | 247 |
| 1 | 1 | 一、SSE 是什么 | 一、SSE 是什么 | 120 |
| 2 | 2 | 1.1 协议格式… | 一、SSE 是什么 > 1.1 … | 1,005 |
| 3 | 3 | 1.2 谁来解析 | 一、SSE 是什么 > 1.2 … | 330 |
| 4 | 4 | 1.3 为什么不用 WebSocket | 一、SSE 是什么 > 1.3 … | 357 |
| 5 | 5 | 二、模型的流式输出长什么样 | 二、模型的流式输出长什么样 | 1,380 |
| 6 | 6 | 2.1 文本增量 | 二、… > 2.1 … | 158 |
| 7 | 7 | 2.2 工具调用的 JSON 碎片 | 二、… > 2.2 … | 5,642 |
| 8 | 8 | 2.3 一个完整的解析循环 | 二、… > 2.3 … | 1,857 |
| 9 | 8 | 2.3 一个完整的解析循环 | 二、… > 2.3 … | 808 |
| 10 | 8 | 2.3 一个完整的解析循环 | 二、… > 2.3 … | 672 |
| 11 | **10** | 3.1 两种执行时机 | 三、边说边做 > 3.1 … | 149 |
| 12 | 11 | 3.2 不是所有工具都能提前执行 | 三、边说边做 > 3.2 … | 268 |
| 13 | 12 | 3.3 结果按什么顺序返回 | 三、边说边做 > 3.3 … | 175 |
| 14 | 13 | 四、多家提供商的差别 | 四、多家提供商的差别 | 324 |
| 15 | 14 | 五、工具审批不需要 WebSocket | 五、… | 382 |
| 16 | 15 | 小结 | 小结 | 217 |

注意三处：

1. **`ordinal` 与 `sectionIndex` 不相等**：`ordinal` 只数块，`sectionIndex` 数小节。
2. **`sectionIndex` 从 8 跳到 10**：小节 9「三、边说边做」没有正文，不产块，但它的下标被占着；`3.1` 仍然能靠它拼出正确面包屑。
3. **同一小节的多块共享 `sectionIndex` / `heading` / `headingPath`**，只有 `ordinal` 和 `text` 不同。同节上限就是按 `sectionIndex` 数。

写入与读取：

- 写入：`reindexArticle` 在内存里生成全部块，**一个事务**里 `deleteMany` + `create`，写完更新 `ragIndexBuildHash`。
- 读取：SQLite 不保证行的物理顺序；凡是要文档顺序（调试、邻近扩展、确定性 tie-break）的地方，必须 `ORDER BY ordinal`，不能依赖插入顺序。
- 检索结果的**展示顺序是相关度**（再经 MMR），不是 `ordinal`；`ordinal` 只用于稳定 tie-break 与将来的邻近扩展。

#### 1,200 是怎么定的（它不是推导出来的）

先说结论：**这是一个起点，不是从公式推出来的常数。** 当前语料还不足以把它精确到某个值。

定它的三个依据：

1. **不是模型限制**：`text-embedding-v4` 单条上限 8,192 token，1,200 字符远低于它。所以 1,200 是检索粒度选择，不是 API 逼出来的。
2. **与片段预算的比例**：每条结果片段 400 字符、5 条、总载荷 3,000。1,200 的块让片段覆盖约 1/3；块太小（400）片段就覆盖全文、没有上下文；块太大（3,000）片段只覆盖 13%，命中点可能不在片段里。
3. **段落实测**：本仓已发布文章的普通段落 p50 = 36、p90 = 125、最长 293 字符。1,200 ≈ 7~10 个普通段落，够装下一个完整论点，又不至于把多个主题混进一个向量。

当前语料上的扫描（代码块按 6,000 原子；**图片占位符实施前**测得）：

| 段落目标 | 全站块数 | 大文章块数 |
|---|---|---|
| 600 | 27 | 19 |
| 900 | 26 | 18 |
| **1,200** | **26** | **18** |
| 1,500 | 26 | 18 |
| 1,800 | 26 | 18 |

> 图片占位符实施后（旧的 7 篇基线），1,200 档为 **25 / 17**；新增第 8 篇后全站总块数为 40，900~1,800 无区别的结论不变。

**900~1,800 在当前 8 篇语料上没有任何区别**——因为大多数小节都短于 900，长小节又被代码块主导。所以现在说「1,200 最优」是没有数据支撑的；它只是常见区间（约 500~1,500 字符）偏上的一个合理起点。

真正的定值要靠评测：`rag.ts eval` 分别用 600 / 900 / 1,200 / 1,500 / 1,800 跑同一组查询，比较 recall@5 与 MRR。**改这个值必须全量重建**：块边界变了，向量和 BM25 词频都会变。

#### 为什么不做滑动窗口 / 重叠

- 小节和段落已经是干净的语义边界；滑动窗口会把同一段内容塞进两个块，**重复付费、重复索引**，MMR 还要额外去重。
- 切分优先级已经尽量避免切断句子（换行 → 句末标点 → 硬切）。
- 如果将来评测发现边界处的 recall 明显下降，再加 10% 重叠；**现在不加**。

#### 为什么不做「语义切块」（用 embedding 找切点）

- 多一次模型调用、结果不确定、难以解释；
- 博客本身有作者写的标题，已经是最好的语义边界。
- 本期不做。

### 5.2 切词（`src/agent/rag/tokenize/tokenize.ts`）

同一个函数同时服务「建库词频」与「查询词」。目标不是「切出语言学正确的词」，而是「切出有区分度的检索项」。

**为什么不能把所有相邻两字都当词**：`前缀缓存怎么实现` 会产出跨词的 `存怎`、`么实`。其中 `么实` 在评测语料里 df=1、idf 很高，实测把一篇与查询无关的《用户反馈》文档顶到了第一，真正讲 RAG 的文档排第二。废词不是「不贡献分数」——**罕见的废词反而会因为 idf 高而贡献很多**。

#### 规则

1. `NFKC` + 小写。
2. 用 `Intl.Segmenter` 逐段扫描：
   - 拉丁 / 数字的 `isWordLike` 段 → 长度 ≥2 产出；单个数字保留。
   - CJK **多字段（≥2 字）** → 直接产出（这是词典词，如 `部署`、`服务器` 被切成 `服务`+`器`）。
   - CJK **单字段（1 字）** → 停用词就断开；否则进入「未识别段」。
3. 遇到多字段 / 拉丁词 / 标点 / 停用字时结算未识别段：
   - 未识别段长度 ≥2 → 产出段内**所有相邻二元组**（`前缀缓存` → `前缀/缀缓/缓存`）。
   - 未识别段前面紧邻一个词典词 → 额外产出「词典词末字 + 段首字」一个二元组（补 `据库`、`务器`、`辑器`）。
4. 停用词只做**最小集**：`的/了/是/在/和/与/就/也/都/而/及/或/这/那/有/不/我/你/他/它` + `我们/你们/他们/一个/这个/那个/怎么/什么/为什么/如何/可以/没有/就是/不是/还是/也是` + 英文 `the/a/an/of/to/and/or/is/are/was/were/in/on/for/with/this/that/it`。
   **不要**把 `中/上/下/从/对/为/以/会/能/要/让/给/到` 这类单字放进停用表——它们是领域词的一部分（`主从`、`上游`、`下游`、`会话`、`能力`）。实测把 `从` 当停用字会让 `主从复制` 只剩 `复制`。

> **「未识别段」不是「句子」。** 它只由 Segmenter 的**连续单字段**组成；任何多字词典词、标点、空白、拉丁词、停用字都会把它打断。我们不会把整句里的单字收集起来统一配对——那样会跨标点、跨词造出更多废词。`前缀缓存怎么实现` 里的未识别段只有 `前缀缓存` 这四个字，`怎么` 是词典词，它把后面的 `实现` 隔开了。

```ts
// 伪代码：未识别段 = 连续的「词典不认识的中文单字」
function tokenize(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase();
  const output: string[] = [];
  let unrecognizedChars: string[] = [];
  let previousWordTail: string | null = null;

  const flushUnrecognizedChars = () => {
    if (unrecognizedChars.length > 0) {
      // 词典词尾 + 段首字：补 据库 / 务器 / 辑器
      if (previousWordTail !== null) output.push(previousWordTail + unrecognizedChars[0]);
      // 未识别段内部：补 前缀 / 缀缓 / 缓存
      for (let index = 0; index < unrecognizedChars.length - 1; index += 1) {
        output.push(unrecognizedChars[index] + unrecognizedChars[index + 1]);
      }
    }
    unrecognizedChars = [];
    previousWordTail = null;
  };

  for (const segment of segmenter.segment(normalized)) {
    if (!segment.isWordLike) { flushUnrecognizedChars(); continue; }
    const word = segment.segment.trim();
    if (!word) { flushUnrecognizedChars(); continue; }

    if (isCjk(word)) {
      if (word.length === 1) {
        if (STOPWORDS.has(word)) { flushUnrecognizedChars(); continue; }
        unrecognizedChars.push(word);
      } else {
        flushUnrecognizedChars();
        if (!STOPWORDS.has(word)) {
          output.push(word);
          previousWordTail = Array.from(word).at(-1) ?? null;
        }
      }
    } else {
      flushUnrecognizedChars();
      if (word.length >= 2 || /^[0-9]$/.test(word)) output.push(word);
    }
  }
  flushUnrecognizedChars();
  return output;
}
```

#### 实际输出（本机实测）

| 输入 | 输出 | 说明 |
|---|---|---|
| `部署事故` | `部署, 事故` | 词典词直接命中，**没有** `署事` |
| `前缀缓存怎么实现` | `前缀, 缀缓, 缓存, 实现` | 未识别段内补二元组；**没有** `存怎`、`么实` |
| `Rust 重写部署事故` | `rust, 重写, 部署, 事故` | `重`+`写` 是未识别段 → `重写` |
| `服务器` | `服务, 务器` | 词典切成 2+1，补 `务器` |
| `数据库` / `编辑器` / `中间件` | `数据,据库` / `编辑,辑器` / `中间,间件` | 同上 |
| `主从复制` | `主从, 复制` | `主`+`从` 是未识别段 |
| `线程` / `限流` / `网关` | `线程` / `限流` / `网关` | 词典切成两个单字 → 未识别段内二元组 |
| `text-embedding-v4` | `text, embedding, v4` | 拉丁词边界 |
| `锁` | `（空）` | 单字查询走兜底，见下 |

#### 对照实验：全量二元组 vs 词典 + 未识别段

语料：本仓 `docs/` 的 66 个 Markdown 文件、665 个块（只是评测用，不是博客正文）。BM25 参数相同。

| 查询 | 全量二元组的 top-1 | 词典 + 未识别段的 top-1 |
|---|---|---|
| `前缀缓存怎么实现` | **09-用户反馈 12.43** ❌（`么实` 贡献 5.73） | **12-RAG 12.19** ✅ |
| `部署事故` | 12-RAG 16.81 | 12-RAG 9.66 ✅（排名不变，虚高消失） |
| `数据库写锁` | 部署与运维 17.10 | 部署与运维 17.40 ✅ |
| `向量检索怎么切块` | 12-RAG 22.6 | 12-RAG 15.2 ✅ |

结论：**废词确实能把错误文档顶到第一；改成「词典词 + 只补未识别段」后，这类错误消失，其余查询排名不变。**

#### 仍然会有的废词，以及怎么治理

**能自动消掉的：跨词废词。**

- `署事` / `量检`：词典词（`部署`、`事故`、`向量`、`检索`）直接产出，不再拆内部二元组；
- `存怎` / `么实`：未识别段在词典词 / 停用词 / 标点处截断，不跨段配对；
- `缀的`：停用字本身就是边界。

**消不掉的：未识别段内部的边界。**

`数据库写锁` 的 Segmenter 输出是 `数据 | 库 | 写 | 锁`；`库写锁` 是同一段连续单字，算法无法知道 `数据库` 在这里结束、`写锁` 从这里开始。于是会产出 `库写`；`服务器限流` 会产出 `器限`。

治理分四层，从源头到结果：

| 层 | 做法 | 作用 |
|---|---|---|
| 1. 切词规则 | 词典词 + 未识别段 + 停用词边界 + 词尾补一个二元组 | 消掉所有**跨词典词 / 标点**的废词 |
| 2. 小领域词表 | 只收录反复出问题的 2+1 词：`数据库`、`服务器`、`编辑器`、`浏览器`、`编译器`、`中间件`…；最长匹配，命中整词产出 | 把 `库写` / `器限` 从源头消掉 |
| 3. FTS5 + 覆盖下界 | FTS5 只召回含查询词的块；候选回表后，查询 ≥2 个 token 时至少命中 2 个（1 token 查询至少命中 1 个） | 单个废词再稀有，也带不进候选；不再全表扫描 |
| 4. 混合检索 | 向量 0.7 / 关键词 0.3；MMR + 同节上限 | 关键词单独的废词命中权重只有 0.3，很难进最终 5 条 |

**不做什么：**

- 不上一整套 jieba 词典：维护成本高，领域词仍要自己加；规则 + 小词表已经够；
- 不全局封顶 idf：会连带打死 `CancelToken` 这类合法稀有词；
- 不把废词黑名单当主手段：换个语料就失效；要加就加进第 2 层的领域词表。

**怎么发现新废词**：`rag.ts eval` 打印每次查询的 token、df、每块命中数。df ≤ 2 且只命中一个 token 的块如果排进前五，就是要治理的信号。词表进 `tokenizerSpec`，改完 `verify` 会因 signature 变化报告需要重建。

#### 其他规则

- **查询 token 必须去重**后再拼 `MATCH`、再数覆盖命中；文档侧 `termFrequency` 仍保留计数（同一词在正文出现 3 次就是 3）。
- **查询与文档必须用同一个 `tokenize`**。改分词规则 = 改索引口径，必须全量重建；`termFrequency` 是建库时存下的，`chunk_fts` 也要重建。
- 查询侧切完为空（例如 `锁`）→ **返回「站内没有」**，不退回全表字面扫描；单字查询不是这套检索的目标，别为了它把生产路径重新变成 O(N)。
- 查询 token 上限 16 个，防止模型传整段话导致检索面过宽。
- **建库时只切一次**：文档侧建库时切好并写入 `chunk_fts`；查询时只切查询串，不会重复切 1,200 字的块。

#### 规模（实测）

| 样本 | token 数 | 唯一词 | 词频表 JSON | 耗时 |
|---|---|---|---|---|
| 1,200 字纯中文块 | 548 | 346 | ~4.1 KB | — |
| 旧 7 篇语料 15,749 字（中文占 18%） | 2,624 | 1,679 | ~20 KB | 6 ms |
| `docs/` 评测语料 79.8 万字 / 665 块 | 151,445 | — | — | ~0.3 s（一次性） |

### 5.3 向量化与缓存（`src/agent/rag/embedding/embedder.ts`）

```ts
export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  /** kind 只为预留 query/document 非对称向量；当前实现可忽略 */
  embed(texts: readonly string[], kind: 'document' | 'query'): Promise<number[][]>;
}
```

DashScope 实现：

- 端点：`https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings`（你给的兼容接口；`dimensions` 官方示例支持）。
- `model: 'text-embedding-v4'`、`dimensions: 1024`、`input: texts`。
- **批次约束（官方文档表格）**：`text-embedding-v4` 单次最多 **10 条**，单批次最大 **33,000 token**，单条文本上限 8,192 token。1,200 字符的中文块约 1,200 token，10 条约 1.2 万，能装下；6,500 字符的代码块约 3,000~5,000 token，10 条会超。所以仍按「估算 token = 字符数 × 1.2」累加，超过 **28,000** 就切批（留 5,000 的余量）。
- 建索引：超时 **8 秒**；429 / 5xx 重试一次（500ms 抖动）；401 / 403 立即中止本次建索引，不逐块重试。建索引在后台跑，等得起。
- 查询向量：超时 **3 秒，不重试**；失败直接退纯关键词。检索在用户面前，等 8 秒再重试一次等于把整轮拖死。
- **响应校验**：兼容接口的 `data[]` 带 `index`，必须按 `index` 排序后再与输入对齐（不要假设返回顺序）；`data.length` 必须等于本批文本数，每条向量长度必须等于配置的 `dimensions`，否则整批判失败。上游偶尔会以 200 返回 `{ code, message }` 形状的错误体，也要按失败处理。
- 日志只记「批次数 / 成功数 / 失败原因分类」，**不记正文**。

**缓存流程（内容寻址）**：

1. 每个块的向量输入文本（`《标题》 + 标题路径 + 正文`）算：
   ```text
   embeddingSignature = sha256(JSON.stringify({
     template: EMBEDDING_INPUT_TEMPLATE,   // 实际拼字符串用的模板字面量
     model, dimensions, kind,
   }))
   hash = sha256(embeddingSignature + "|" + text)
   ```
   - 模板是**代码里的真实字面量**：改分隔符 / 拼接顺序，signature 自动变，不需要手改版本号；
   - `kind` 目前只有 `document`；将来若要缓存查询向量，用 `query`，两者不会互相命中；
   - 模型与维度进 signature：换模型后哈希全变，不会误用旧空间的向量。
2. `SELECT hash FROM TextEmbedding WHERE hash IN (...)`：
   - 命中的直接复用，未命中的才送 API；
   - `IN` 列表按 500 个一批（SQLite 参数上限），不要一次塞几千个。
3. 未命中的文本按 §5.3 的批次规则送 API。
4. 每个返回向量：`Float32Array` → `Buffer`，**逐条 `upsert`** 写 `TextEmbedding`（`update: {}`，避免并发时覆盖已有行）。
5. 回填 `ArticleChunk.embeddingHash`。

**「写缓存」与「回填链接」是两步，这是失败语义的关键**：

- 第 4 步成功、第 5 步失败 / 进程崩：缓存行已经在了；下次 reindex 的 `fillMissingEmbeddings` 先查缓存，命中就**只补链接，不再调 API**。
- 第 4 步失败（整批）：这一批的块保持 `embeddingHash = null`；之前成功的批次不回滚。
- 块写入了、向量全失败：关键词通道照常可用；`ragIndexBuildHash` **仍然可以置上**——它表示「块文本是新的」，不表示「向量齐全」。`stats` 里「待向量化块数」会大于 0。
- 只有**文档向量**进 `TextEmbedding`；查询向量不缓存（短、变化多、命中率低）。
- 删文章只删块；`TextEmbedding` 行保留，可能还被别的块引用。

### 5.4 索引新鲜度的唯一判据

`Article.ragIndexBuildHash = sha256(indexSignature + "|" + model + "|" + dimensions + "|" + title + "\n" + content)`。

`indexSignature` **不是手写版本号**，而是从实际规则算出来的：

```text
indexSignature = sha256(JSON.stringify({
  chunkingSpec: {
    maxChars, atomicMaxChars, minChars, hardMaxChars,
    splitPriority: ['blankLine', 'newline', 'sentencePunctuation', 'hardCut'],
    mergeStrategy: 'preferNext',
  },
  tokenizerSpec: {
    stopwords: [...STOPWORDS].sort(),
    domainTerms: [...DOMAIN_TERMS].sort(),
    latinMinLength, queryTokenCap,
  },
  ftsSpec: {
    table: 'chunk_fts',
    tokenizer: 'unicode61',
    removeDiacritics: 0,
    tokenchars: '',
    columns: ['tokens', 'chunkId', 'articleId'],
  },
  chunkingSampleOutput: buildChunks(SIGNATURE_SAMPLE_ARTICLE),          // 固定样本 → 固定块边界
  tokenizerSampleOutput: SIGNATURE_SAMPLE_TEXTS.map(tokenize),          // 固定样本 → 固定 token 序列
  embeddingInputSampleOutput: buildEmbeddingInput(SIGNATURE_SAMPLE_CHUNK),
}))
```

两层自动失效，不依赖任何手写版本：

1. **参数派生**：把实际常量（1,200 / 6,000 / 200 / 6,500、停用词表、领域词表、FTS5 tokenizer 配置、模板）序列化后哈希。改任何一个值，signature 自动变。
2. **行为样本**：拿固定样本跑 `buildChunks` / `tokenize`，把输出也哈希进去。即使参数没变、只改了算法（比如未识别段的判定顺序），只要样本输出变了，signature 也会变。

`SIGNATURE_SAMPLE_ARTICLE` 要覆盖关键规则：多级标题、空小节、超长段落、长代码块、表格、停用词、未知词段。`SIGNATURE_SAMPLE_TEXTS` 至少覆盖 `部署事故` / `前缀缓存怎么实现` / `服务器` / `主从复制` / `锁`。

**残留风险**：改了算法但样本没覆盖到，signature 不会变。处置办法不是加版本号，而是**改规则时顺手加一个样本用例**——和加回归测试同一个纪律，但不会忘记「升版本」这种隐蔽动作。

配套命令：

- `rag.ts verify`：逐篇比较「库里存的 `ragIndexBuildHash`」与「现在算出来的」，列出不一致的文章；
- `rag.ts reindex --changed`：只重建这些文章。

改规则后的流程变成：改代码 → `verify` 看到全部文章不一致 → `reindex --changed`。不需要记得改任何常量。

**不要用 `Article.updatedAt` 当版本号**：草稿自动保存也会改它，会造成「改个草稿就重建索引」。

| 时机 | 动作 |
|---|---|
| 后台 `PATCH` 改了 `title` / `content` / `published` | **同一个 `prisma.$transaction`** 里：`article.update` 清块 + `ragIndexBuildHash: null`，再 `deleteFtsByArticle`；然后 `after(() => reindexArticle(id))` |
| 后台 `POST` 新建且 `published: true` | `after(() => reindexArticle(id))` |
| 只改 `draftContent` / 标签 / slug | **不触发**。`draftContent` 自动保存很频繁，绝不能让它花钱 |
| `published: false` | 同一事务删块 + 删 FTS + 清 `ragIndexBuildHash` |
| 删除文章 | `ArticleChunk` 级联删除；`AFTER DELETE` 触发器删 FTS；`TextEmbedding` 保留（内容寻址，多块共享） |
| `reindexArticle` 发现自己算出的 hash 与库里的相同 | 不重建块，只补缺失的 FTS 行与 `embeddingHash` 为 null 的块；块数不对则整篇重建（上次失败 / 表被删的遗留） |
| 直接改库（Prisma Studio / 脚本 / 手工 SQL） | **不触发任何东西**；靠 `rag.ts verify` 发现哈希不一致 |
| `prisma/seed.ts` / 批量导入 | seed 本身**不建索引**（CI 里可能没有 Key）；部署后手动 `rag.ts reindex --all` |
| 服务启动 | 只打印「待重建文章数 / 待向量化块数」，**不自动重建**——部署即烧钱不可接受 |

**触发的是「字段变化」，不是「保存动作」**：

- 编辑器自动保存写 `draftContent`，不改 `content` / `title` / `published` → **不触发**；
- 「更新发布」写 `content` + `published: true` → 触发；
- 新文章第一次自动保存是 `published: false`、只有 `draftContent` → **不建块**；点「发布文章」才建。

**并发不是「草稿保存 vs 重建」**：草稿保存根本不进重建链路。真正的窗口在两次发布之间：

```text
发布 A → 同步清块 / 清 hash → after(reindex A) 开始（要调 embedding，几秒）
  ↓ 用户又点「更新发布 B」
发布 B → 同步清块 / 清 hash → after(reindex B)
  ↓
reindex A 跑完 → 若没有快照校验，会把 A 的块写回、把 hash 置上
```

快照校验让 reindex A 在写事务里发现正文已经是 B，**整笔回滚**；B 的重建随后写入正确块。所以这个问题与「草稿保存是否触发」无关，只与「重建是异步的、期间可能又发布一次」有关。

**不变量**：`ragIndexBuildHash != null` ⇔ 该文章的块与当前 `title + content` 一致，且 `published = true`。检索只读 `article.ragIndexBuildHash != null` 的块，因此**失败重建 = 暂时搜不到**，不会返回旧内容。

### 5.5 索引触发与并发

- 后台路由用 Next 的 `after()`（`next/server`，本项目 16.3.3 支持，见随包文档 `03-api-reference/04-functions/after.md`）在**响应发出后**执行重建，发布响应不被 embedding 网络调用拖住。回调内部必须 `try/catch` 并 `console.error`：`after` 的异常不会回传给请求，未捕获的 rejection 只会变成一条难查的进程日志。
- 同一 `articleId` 的并发重建用**进程内 Promise 表**串行化：`Map<articleId, Promise<void>>`。本仓 PM2 单实例 fork（`ecosystem.config.js`），进程内串行足够。
- **重建事务里要再核一次快照**：`reindexArticle` 开始时读到的 `title + content` 只是快照；写入前在事务里重新 `findUnique`，若已变化（或 `published = false`），**整笔回滚、不写块、不置 hash**。否则会出现这个竞态：第二次保存已经把块删了并把 hash 置 null，第一次重建随后又把**旧内容的块**写回来并置上 hash。
- 脚本与服务的并发重建：两边的块写入都在事务里（删除 + 重建 + 更新 hash），快照校验对两边都生效；最后提交者胜出，不会出现半篇文章的块。不做分布式锁。

### 5.6 重建事务的形状

```ts
// 伪代码；SQLite 不支持子表 createMany，用嵌套 create（AGENTS.md 高压线）
// 每块先生成 id，chunk_fts 才能用同一个 chunkId 回表
const chunkRows = drafts.map((draft) => ({ id: createId(), ...draft }));

await runWithWriteRetry('rag.reindex', () =>
  prisma.$transaction(async (tx) => {
    // 事务内再核一次快照；变了就抛错回滚
    const current = await tx.article.findUnique({ where: { id: articleId } });
    if (
      !current ||
      !current.published ||
      current.title !== snapshot.title ||
      current.content !== snapshot.content
    ) {
      throw new Error('article changed during reindex');
    }

    await tx.article.update({
      where: { id: articleId },
      data: {
        chunks: {
          deleteMany: {},
          create: chunkRows.map((row) => ({
            id: row.id,
            ordinal: row.ordinal,
            sectionIndex: row.sectionIndex,
            heading: row.heading,
            headingPath: row.headingPath,
            text: row.text,
            termFrequency: row.termFrequency,
            tokenCount: row.tokenCount,
          })),
        },
        ragIndexBuildHash: null,
      },
    });

    await tx.$executeRaw`DELETE FROM chunk_fts WHERE articleId = ${articleId}`;
    for (const row of chunkRows) {
      await tx.$executeRaw`
        INSERT INTO chunk_fts(tokens, chunkId, articleId)
        VALUES (${row.tokens}, ${row.id}, ${articleId})
      `;
    }

    await tx.article.update({
      where: { id: articleId },
      data: { ragIndexBuildHash: hash },
    });
  }),
);
```

块与 FTS 行在**同一个事务**里写入；FTS 失败就整笔回滚，不会出现「块有、关键词搜不到」。向量化随后进行，块先于向量可用。

取消发布 / 删除文章时，除 Prisma 级联删块外，还要显式 `DELETE FROM chunk_fts WHERE articleId = ?`；4.1.1 的 `AFTER DELETE ON ArticleChunk` 触发器是兜底，防止其他路径漏删。

---

## 6. 检索流水线

### 6.1 读语料与候选回表（`src/agent/rag/retrieval/loadChunks.ts`）

关键词通道**不再**调用全量 `loadSearchableChunks`。它只做两件事：

```ts
// 1) FTS5 只返回 chunkId（见 §6.2）；这里按 id 回表拿 termFrequency / 展示字段
prisma.articleChunk.findMany({
  where: {
    id: { in: chunkIds },
    article: { is: { published: true, ragIndexBuildHash: { not: null } } },
  },
  select: {
    id: true, ordinal: true, sectionIndex: true, heading: true, text: true,
    termFrequency: true, tokenCount: true, embeddingHash: true,
    article: { select: { id: true, title: true, updatedAt: true } },
  },
});
```

`loadSearchableChunks` 是**阶段 2 才新增**的向量通道 / 离线评测加载器，当前 1.4 不实现：

```ts
prisma.articleChunk.findMany({
  where: {
    article: { is: { published: true, ragIndexBuildHash: { not: null } } },
    // D11：文章页会话排除当前文章；控制台（articleId 为 null）不加这条
    ...(excludeArticleId ? { articleId: { not: excludeArticleId } } : {}),
  },
  select: { /* 同上 + embeddingHash */ },
});
```

向量按 `embeddingHash` 再查 `TextEmbedding`，并在 JS 侧过滤 `row.model === config.model && row.dimensions === config.dimensions`。

> **边界**：关键词通道已不扫全表；向量通道仍是 JS 暴力余弦全扫（D3）。如果要求整条链路都不随块数线性增长，下一步必须换 `VectorIndex`（`sqlite-vec` 或外部向量库），不是再改 BM25。

**Float32 转换注意点**：SQLite 返回的 `Buffer` 的 `byteOffset` 不保证 4 字节对齐，直接 `new Float32Array(buffer.buffer, buffer.byteOffset, …)` 可能抛 `RangeError`。安全写法是复制：

```ts
function decodeVector(buffer: Buffer): Float32Array {
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  return new Float32Array(copy.buffer);
}
```

**内存缓存（可选，第二阶段）**：单例挂在 `globalThis`（同 `src/lib/prisma.ts` 的写法），键是 `Setting` 里的 `rag.corpusVersion`（每次重建事务里 `Date.now()` 递增）。版本不一致就整份重载。当前语料只有几十块，第一阶段**不做缓存**；等实测查询 P95 超过 50ms 再加。

### 6.2 关键词通道：FTS5 候选 + 结果级下界

**决策 A**：关键词通道不再用 JS 遍历全部块。FTS5 负责倒排召回和 `bm25()` 排序；我们的 `tokenize` 决定词边界；覆盖下界在候选回表后做。

#### 词边界仍由我们决定

写入 `chunk_fts` 的 `tokens` 是：

```text
tokenize(title + "\n" + headingPath + "\n" + text).join(' ')
```

`chunk_fts` 用 `tokenize = "unicode61 remove_diacritics 0"`。因为 token 之间已经有空格，`unicode61` 实际只做空格切分；它不再从连续中文里猜词。注意：

- 我们的 `tokenize` 已经 NFKC + 小写；`remove_diacritics 0` 避免 FTS5 再去变音符号，导致 `termFrequency` 与 FTS 词不一致；
- 如果 token 里可能含 `-` / `_`，建表时加 `tokenchars '-_'`，或者保证 token 只含字母/数字/汉字；
- 查询侧必须用同一个 `tokenize`，每个 token 加双引号后拼 `MATCH`；token 内的 `"` 要转义成 `""`，防止被当成 FTS5 语法。

#### 查询步骤

1. `tokenize(query)` → 去重 → 封顶 16 个 token。
2. 拼 `MATCH`：
   - 1 个 token：`"t"`；
   - 2 个 token：`"a" AND "b"`（把「两个都命中」下推给 FTS5）；
   - ≥3 个 token：`"a" OR "b" OR ...`，回表后再做 2-token 下界。
3. 查候选：

```sql
SELECT chunkId, articleId, -bm25(chunk_fts) AS keywordScore
FROM chunk_fts
WHERE chunk_fts MATCH ?
  AND articleId != ?          -- 文章页会话排除当前文章；控制台传 null 时不加
ORDER BY keywordScore DESC
LIMIT ?;                      -- K = max(limit * 10, 50)
```

`bm25()` 返回负分，越负越好；`-bm25()` 转成正分，后面 min-max 与融合都按「越大越好」处理。

4. 按 `chunkId` 回表拿 `termFrequency` / 展示字段（§6.1）。
5. 覆盖下界：数命中几个不同查询 token。

```ts
const matchedTokenCount = queryTokens.filter((token) =>
  Object.hasOwn(chunk.termFrequency, token),
).length;
const requiredMatches = Math.min(2, queryTokens.length);
```

- 查询 1 个 token：至少命中 1 个（不能要求 2 个）；
- 查询 ≥2 个 token：至少命中 **2 个**；
- 不满足的候选丢掉；剩下的取 `limit × 3`（默认 15 条）进入融合。

6. 排序确定性：`keywordScore desc → article.updatedAt desc → articleId → ordinal`；FTS5 自身不保证同分顺序，回表后要补确定性 tie-break。

#### 覆盖下界是结果级，不是索引级

FTS5 的 `MATCH` 只保证「至少命中一个查询词」。2-token 下界是在候选回表后过滤的：

- 查询正好 2 个 token 时，用 `AND` 已经把下界下推给 FTS5，不会漏；
- 查询 ≥3 个 token 时，用 `OR` 取 top-K，再过滤；**排在 K 之外、但命中 2 个 token 的块看不到**。K 取 `max(limit × 10, 50)`，如果 eval 发现漏召回，再加大 K，或改成两两 `AND` 的 OR 组合。

#### 为什么是 A，不是 B

B 是「FTS5 只召回，JS 用我们自己的 BM25 重排」，它需要 N / df / avgdl 三个全语料统计量。FTS5 的 `bm25()` 内部有这些数，但不暴露；B 只能：

- 每次 `COUNT` / `AVG` 扫 FTS 表（又变成 O(N)），或
- 维护 `CorpusStat` + term 统计（多一套一致性维护）。

A 不取这些统计量，直接让 `bm25()` 在 FTS5 内部算，所以没有统计表。代价是：

- FTS5 的 idf 公式与旧 JS BM25 公式不同（`ln((N-n+0.5)/(n+0.5))`，负值压到 `1e-6`）；融合权重需要用 eval 重新校准；
- `bm25()` 用整张 FTS 表的统计，当前文章只做**结果层**排除，idf / avgdl 仍包含它。当前语料 `agent-harness-sse` 占 17/40 块，如果 eval 发现这个偏差影响排序，再评估 B。

覆盖下界规则抽成 `shared` 的 `requiredMatchedTokenCount(queryTokenCount)` + `countMatchedTokens(termFrequency, queryTokens)`，只服务 FTS5 候选过滤。`termFrequency` 只给覆盖下界；`tokenCount` 保留给未来 B / 诊断。FTS5 自己的 docsize 不依赖它们。

#### 常见坑

1. **不要先归一化再过滤**：覆盖下界必须在 min-max 之前；否则不满足下界的候选会占用归一化区间。
2. **`-bm25()` 后才是正分**；直接把 `bm25()` 当正分排序会反。
3. **2-token 查询的 `AND` 是严格全匹配**；如果产品要允许部分匹配，改成 `OR` + 回表过滤，但那就不是 2-token 下界。
4. **`chunk_fts` 必须与 `ArticleChunk` 同事务写**；取消发布 / 删除文章要显式删 FTS 行（触发器兜底）。
5. **`unicode61` 仍会做大小写/变音符号归一化**；分词口径不一致时，FTS 命中了但 `termFrequency` 没有这个键，覆盖下界会误杀。

### 6.3 向量通道

1. 读配置；未启用 / 未配 Key ⇒ 跳过。
2. `embed([query], 'query')`；超时或失败 ⇒ **本通道为空**，记 `degraded = 'vector_unavailable'`。
3. 对每个有向量、且模型/维度匹配的块算余弦：

```ts
function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}
```

4. **先过滤原始余弦**：低于 `minVectorSimilarity` 的丢掉。这一步必须在归一化之前 —— min-max 会把候选里的最高分强行拉到 1，阈值放到归一化之后就没意义了。
5. 取最高 `limit × 3`。

`minVectorSimilarity` 的初值：**0.5**（1024 维中文模型的经验起点），**必须用 §13 的评测脚本在校准集上调**。校准方法：取 10 条站内问题与 10 条站外问题（如「量子纠缠」「红烧肉做法」），打印两者的原始余弦分布；阈值取「站外最高分」与「站内最低分」之间。校准前不知道真实分布时，这个值宁可偏高（宁可少召回，也不要给模型一堆无关块）。

### 6.4 归一化与融合

**为什么不能直接相加**：关键词分数没有上界、还随查询变化；余弦在 `[-1, 1]`（文本通常 0.3~0.8）。直接相加等于让关键词的量纲吞掉余弦。

两路各自取 `limit × 3`（默认 15）条候选，**各自在本路候选内**做 min-max：

```text
vecNorm[id]     = (sim - minVec) / (maxVec - minVec)
keywordNorm[id] = (keywordScore - minKeyword) / (maxKeyword - minKeyword)

fused[id] = 0.7 * (vecNorm[id] ?? 0) + 0.3 * (keywordNorm[id] ?? 0)
```

- `keywordScore = -bm25(chunk_fts)`：FTS5 返回负分，转成正分后才能按「越大越好」归一化。
- 归一化只在**本路候选列表**内做，不能把两路混在一起算 min/max；
- 缺失的一路记 0：这正是「只在一路强」的候选应得的分数；
- `max === min`（单候选 / 全相等）→ 该路所有候选记 **1**，不是 0。记 0 会让单候选通道直接失效。

这两行不是两份实现，而是**同一个纯函数调用两次**：

```ts
function normalizeMinMax(scores: readonly number[]): number[] {
  if (scores.length === 0) return [];
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  // 单候选 / 全相等：这条通道仍然有效，记 1；不能记 0
  if (max === min) return scores.map(() => 1);
  return scores.map((score) => (score - min) / (max - min));
}

const vectorNorms = normalizeMinMax(vectorHits.map((hit) => hit.score));
const keywordNorms = normalizeMinMax(keywordHits.map((hit) => hit.score));
```

三个注意点：

1. **不要把两路分数拼成一个数组传进去**——那会把余弦和关键词混进同一个 min/max；
2. 函数只负责「一条通道内部」的归一化；“某条只在一路出现”由融合时的 `?? 0` 处理；
3. `max === min` 必须返回 **1**。常见的写法 `(score - min) / (max - min || 1)` 在这里会返回 **0**，等于把单候选通道关掉。

**一路不可用时的退化**：某一路为空（未启用 / 失败 / 全部低于阈值 / 无命中）⇒ 另一路权重取 **1.0**，不是 0.7 或 0.3。

**融合前的过滤顺序**（不能反）：

1. 向量：先丢掉原始余弦 < `minVectorSimilarity` 的；
2. 关键词：先丢掉不满足 2-token 下界的；`keywordScore = -bm25()` 必须是正分；
3. 再做 min-max。

先归一化再过滤，会把低分块算进 min/max，压扁真正相关的块。

> `0.7 / 0.3` 是默认值，已进 `RagEmbeddingConfig` 的后台配置（`vectorWeight` / `keywordWeight`；MMR 另有 `mmrRelevanceWeight` / `mmrDiversityWeight`）。A 方案的 idf 公式与旧 JS BM25 公式不同，权重仍要用 `rag.ts eval` 在真实问题上校准（0.6/0.4、0.7/0.3、0.8/0.2）。

#### 边界情况

| 情况 | 处理 |
|---|---|
| 某路只有 1 条 | 该条 norm = 1 |
| 某路所有分数相等 | 全部 norm = 1 |
| 某条只在一路出现 | 另一路记 0 |
| 两路都空 | 返回「站内没有」 |
| 某路为空 | 另一路权重 1.0 |
| 余弦为负 | 先 clamp 到 0，再归一化 |
| 融合同分 | `fused desc → updatedAt desc → articleId → ordinal` |

#### 一个数字例子

两路各 3 条：

```text
向量原始：A 0.82, B 0.78, C 0.75
BM25 原始：B 12.4, C 9.7, D 8.1
```

min-max 后：

```text
A: vec 1.00, bm 0      → 0.7 * 1.00 = 0.700
B: vec 0.43, bm 1.00   → 0.7 * 0.43 + 0.3 * 1.00 = 0.601
C: vec 0.00, bm 0.37   → 0.7 * 0.00 + 0.3 * 0.37 = 0.111
D: vec 0,    bm 0.00   → 0
```

B 两路都强，但向量第一名 A 仍然更高——这是 `0.7 / 0.3` 的取舍：**向量主导，关键词补位**。

#### 为什么用 min-max，而不是别的

| 方法 | 优点 | 缺点 |
|---|---|---|
| min-max（当前） | 简单、可解释、结果在 0~1 | 一个离群值会把其余候选压到接近 0 |
| RRF（倒数排名融合） | 只看名次，不受分数尺度影响，抗离群 | 丢掉「强多少」的信息 |
| z-score | 保留分布形状 | 可能为负、假设正态，解释成本高 |

当前选 min-max，因为候选只有 15 条、规模小、需要可解释。**如果 eval 发现离群值导致排序不稳，再换 RRF**：

```text
fused = 0.7 / (60 + rank_vec) + 0.3 / (60 + rank_bm25)
```

`fuse` 函数换实现即可，调用方不变。

#### 权重不是定死的

`0.7 / 0.3` 是默认值，不是最优。用 `rag.ts eval` 对比 `0.6/0.4`、`0.7/0.3`、`0.8/0.2`，看 recall@5 与 MRR。配置里拆成两个字段：

```ts
const FUSION_VECTOR_WEIGHT = 0.7;
const FUSION_KEYWORD_WEIGHT = 0.3;
```

**不要和 MMR 的 `0.7 / 0.3` 共用一个字段**——它们调的是两件不同的事（融合 vs 多样性），未来会独立变化。

### 6.5 MMR 去重（`src/agent/rag/retrieval/mmr.ts`）

**要解决什么**：融合后的候选池里可能有近重复——同一个大节切成多块、同一段代码出现两次、两篇文章讲同一件事。直接取前 5，模型会拿到 5 条几乎一样的内容，别的章节一条都进不来。

MMR（Maximal Marginal Relevance）每一步在「相关」和「不重复」之间做一次权衡：

```text
MMR(c) = λ * relevance(c) - (1 - λ) * max_{s ∈ selected} similarity(c, s)
```

取 `λ = 0.7`：

```text
MMR(c) = 0.7 * fused[c] - 0.3 * maxJaccard(c, selected)
```

算法：

```text
selected = [fused 最高的候选]                  // 第一条直接录取
while selected.length < limit 且还有候选:
  for 每个未入选 c:
    duplicate = max_{s ∈ selected} jaccard(bodyTokens(c), bodyTokens(s))
    mmr(c)    = 0.7 * fused[c] - 0.3 * duplicate
  选 mmr 最高者
  若它会让同一 (articleId, sectionIndex) 超过 2 块 → 跳过，继续找下一个
  所有候选都被同节上限挡住 → 放宽上限（3、4…）再选
```

#### 为什么 similarity 用正文 token 的 Jaccard

- **只算正文**，不含标题与标题路径：同一篇文章的每个块都共享标题，算进去会让不同小节看起来很像；
- **token 集合来自 §5.2 的 tokenizer**，与 BM25 同一口径；
- `Jaccard = |A ∩ B| / |A ∪ B|`，两边都空时记 0（避免除零）。

为什么不用 embedding 余弦做 similarity：

- 向量可能不可用（没配 Key / 超时），MMR 不能因此失效；
- 词面重复已经能抓住「子块重复、代码重复、同段复述」这几类主要冗余；
- 语义重复（换个说法讲同一件事）交给融合分数和向量通道，不在这里再加一层成本。

如果以后 eval 发现语义重复漏得多，可以把 similarity 换成 `max(jaccard, cosine)`；接口不变。

#### 为什么第一条直接录取

MMR 在「还没有已选项」时没有 diversity 项，公式退化成 `0.7 * fused`，选出来就是 fused 最高的那条。直接录取与它等价，还省一次循环。

#### 同节上限为什么必须在 MMR 之外再加

一个 5,642 字符的大节被切成 5 块，**子块之间正文不重叠**，Jaccard 可能很低——MMR 不认为它们重复。于是 5 条结果可能全来自这一节。

所以加一条硬约束：同一 `(articleId, sectionIndex)` 最多 2 块。它和 MMR 是两件事：

| 机制 | 解决什么 |
|---|---|
| MMR | 内容层面的近重复（同段、同代码、换词复述） |
| 同节上限 | 结构层面的集中（同一大节切成多块） |

#### 一个数字例子

候选：

```text
A: fused 0.90
B: fused 0.85，与 A 的 Jaccard 0.80
C: fused 0.70，与 A 的 Jaccard 0.10
D: fused 0.65，与 A 的 Jaccard 0.00，与 B 的 Jaccard 0.90
```

第一条选 A。然后：

```text
B: 0.7*0.85 - 0.3*0.80 = 0.355
C: 0.7*0.70 - 0.3*0.10 = 0.460   ← 选 C
D: 0.7*0.65 - 0.3*0.00 = 0.455
```

C 的原始相关度比 B 低，但 B 和 A 太像，所以 C 先入选。这就是 MMR 的作用：**宁要一条稍弱但不重复的证据，也不要两条几乎一样的强证据。**

#### 边界情况

| 情况 | 处理 |
|---|---|
| 候选少于 limit | 全部返回，不做补齐 |
| 两路合并后为空 | 返回「站内没有」 |
| 同一条在两路都出现 | 先按 chunk id 合并成一条，再算 fused |
| Jaccard 两边都空 | 记 0 |
| 所有候选都被同节上限挡住 | 放宽上限（3、4…），直到选满 limit 或没有候选 |
| MMR 同分 | `fused desc → updatedAt desc → articleId → ordinal` |

#### 成本

- 候选 ≤ 30，选 5 条；两两 Jaccard 最多 435 对；
- 每个块正文切一次 token（≤30 次），按 1,200 字算约几毫秒；
- 相比一次 embedding 网络调用（100~400ms），MMR 的成本可以忽略。

#### λ 是起点，不是最优

`0.7 / 0.3` 与融合权重数值相同，但**必须是独立配置字段**：

```ts
const MMR_RELEVANCE_WEIGHT = 0.7;
const MMR_DIVERSITY_WEIGHT = 0.3;
```

调参方向：

- 结果经常来自同一主题、缺其他章节 → 提高 diversity（0.6/0.4）；
- 为了多样性牺牲了明显最相关的那条 → 提高 relevance（0.8/0.2）。

### 6.6 结果装配

输入：MMR 选出的 ≤ `limit` 条块，每条带 `article.id`、`article.title`、`heading`、`text`、`sectionIndex`、`ordinal`。

#### 每条结果

```text
[1] 文章标题：《文章标题》
文章小节：叶子小节名
文章id：article-id
<片段，最多 400 字符>
```

- **三行抬头，不压成一行**：单行的「标题 · 小节（id: …）」会让模型分不清哪一段是小节名、`id` 是什么；拆行后每个字段自带标签，跨文章读正文时不会传错。
- **必须带文章 id**：`read_other_article_section` 的入参就是它；旧实现没印标识，模型只能猜，`search_article_snippets → read_other_article_section` 这条链本来就是断的。
- **只展示叶子 `heading`，不展示 `headingPath`**：`resolveSectionTarget` 有「查询串包含某个标题」的兜底，模型若把整条面包屑传给 `read_other_article_section`，会先命中文档顺序在前的 H2，读错小节。
- **不展示分数、来源（向量/关键词）、`ordinal`、`sectionIndex`**：模型不需要，原始分数还会误导它；顺序已经表达了相关度。
- 标题 / 小节名 / 文章 id / 片段都是文章数据，进 `content`，由 `wrapToolResultPayload` 统一加不可信信封。

#### 片段怎么开窗

1. 按查询 token 顺序，找**第一个确实出现在 `chunk.text` 里**的 token（大小写不敏感的字面量包含）；
2. 找到 → `clipTextAroundAnchor(text, anchor, 400)`，围绕命中的那一行向两侧交替扩张；
3. 一个都没找到（纯语义命中）→ 从块首开 400 字符；
4. 块本身不足 400 → 原样返回，不加省略号。

不要直接拿 `queryTokens[0]` 当锚点：它可能只出现在标题里，正文里没有；拿它开窗会把窗口开在一段不含它的文字上。

#### 总预算

- `SEARCH_ARTICLE_SNIPPETS_LIMITS.resultMaxChars = 3000`（与 400 的关系见 §7.3）；
- 5 条 ×（三行抬头约 90~140 + 片段 400）≈ 2,450~2,700，加脚注仍在 3,000 内；
- 装不下时从最后一条开始丢，**至少保留第一条**，并在脚注里写明截断；
- 长度按**码点**算（`codePointLength`），不要用 `.length`（代理对会算成 2）。

#### 没有命中

```text
status: 'ok'
content: ''
footnote: '【检索结果】站内没有匹配的已发布文章。可以换个关键词再试，或基于已有信息回答。'
```

**不是 error**：工具正常跑完，结论就是「站内没有」。标 error 会让「连续工具失败」护栏提前收轮。

#### 脚注（我们自己的话，围栏之外）

```text
【检索说明】共召回 N 个片段，按相关度与多样性选出前 K 条。
片段是从原文截取的，不是完整小节；细节请用 read_other_article_section 读原文。
```

降级 / 截断时追加：

| 情况 | 追加 |
|---|---|
| 向量通道不可用 | `本次仅按关键词匹配（语义检索暂不可用）。` |
| 向量通道未启用 | `语义检索尚未启用。` |
| 载荷被截断 | `结果已按长度截断（上限 3000 字符）。` |

脚注里**不得插入任何外部字符串**（标题、小节名、片段都不行）——它写在围栏之外，混进外部文本等于自相矛盾。

#### 一个完整例子

```text
[1] 文章标题：《Agent 流式响应：从 SSE 到"边说边做"》
文章小节：2.2 工具调用的 JSON 碎片
文章id：cm3xk2…
data: {"id":"dd4e3d338d64","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":""}}]}}]}

data: {"id":"dd4e3d338d64","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{"}}]}}]}

[2] 文章标题：《SQLite 部署笔记》
文章小节：WAL 与备份
文章id：cm3xk3…
生产环境开启 WAL 后，备份不能直接拷主文件……
```

- 第 1 条是关键词命中（`tool_calls` 这类 token），片段围绕命中的代码行；
- 第 2 条是语义命中，正文里可能没有查询原词，所以从块首开窗。

---

## 7. 工具层改造（`src/agent/tool/searchArticleSnippets.ts`）

### 7.1 接口

```ts
export async function searchArticleSnippets(
  params: { query: string; limit: number },
  deps: { rag: RagStore; currentArticleId: string | null },
): Promise<SearchArticleSnippetsResult>;
```

`RagStore = Pick<PrismaClient, 'articleChunk' | 'textEmbedding' | 'setting' | '$executeRaw' | '$executeRawUnsafe' | '$queryRaw'>`（检索侧，含 FTS raw SQL）；索引侧用 `RagIndexStore = RagStore & Pick<PrismaClient, 'article' | '$transaction'>`。类型定义放 `src/agent/rag/shared/store.ts`，避免 `registry.ts` 反向 import 检索实现。

`ToolCallDeps` 增加 `rag: RagStore`；`src/agent/driver/loopDriver.ts` 的 `executeTool` 传入 `prisma`。当前文章 id 取自既有的 `deps.article.articleId`（控制台为 null）。只有这一处构造 `ToolCallDeps`（已核对），改动面可控。

执行流：

```text
executeSearchArticleSnippets(raw, deps)
  → parseSearchArticleSnippetsArguments(raw)             // 失败：error + arguments_invalid
  → searchArticleSnippets(
       { query, limit },
       { rag: deps.rag, currentArticleId: deps.article.articleId },
     )
       → retrieveChunks({ query, limit, excludeArticleId, store })
       → formatSearchResult({ hits, degraded, candidateCount })
  → { status: 'ok', content, footnote }        // 没命中也是 ok
```

失败边界：

- 入参不合法 → `status: 'error'`、`arguments_invalid`，脚注是我们自己的话；
- 数据库读失败 → `status: 'error'`、`tool_failed`，不把 Prisma 错误文本外传；
- embedding 失败 / 未启用 → **不是 error**，`retrieveChunks` 返回 `degraded`，结果走 BM25，脚注说明；
- 额度用尽 → 闸门在 `execute` 之前就拒了，不会进入检索。

### 7.2 删除 / 保留

| 符号 | 处理 |
|---|---|
| `rankSections` | **删除**（被 `retrieveChunks` 取代） |
| `splitQueryTerms` | **删除**（被 `tokenize` 取代） |
| `countOccurrences` | **删除** |
| `firstMatchingTerm` | 由 `rag/retrieval/searchResult.ts` 的 `buildSnippet` 取代 |
| `searchArticleSnippets` | 改成调用 `retrieveChunks` |
| `parseSearchArticleSnippetsArguments` / `clampResultItems` | 保留，调整上界；结果装配改用 `rag/retrieval/searchResult.ts` |
| `scannedPostLimit` | **删除**（不再按文章粗筛） |
| `queryTermMaxCount` | **删除**（切词交给 `tokenize`） |

### 7.3 上界调整

| 常量 | 旧值 | 新值 | 理由 |
|---|---|---|---|
| `queryMaxChars` | 40 | **80** | RAG 查询可以是短句，40 字会逼模型把问题压成关键词 |
| `defaultResultItems` | 3 | **5** | 你定 5 条 |
| `maxResultItems` | 5 | 5 | 不变 |
| `snippetMaxChars` | 400 | 400 | 单条展示窗口，与块大小无关 |
| `resultMaxChars` | 3000 | 3000 | 见下：低于 4000 硬上限，给标签/脚注留余量 |
| `dailyLimit` | 50 | 50 | 不再按文章数放大成本；查询向量每个用户每天最多 50 次 |

#### 400 / 3000 / 4000 是什么关系

这三个数不是 RAG 新造的，前两个沿用自旧检索工具的既有常量：

- **`SEARCH_ARTICLE_SNIPPETS_LIMITS.snippetMaxChars = 400`**：单条结果的**展示窗口**。块可以是 1,200 字符，也可以是 5,642 字符的代码示例；展示时只截 400，要全文用 `read_other_article_section`。
- **`SEARCH_ARTICLE_SNIPPETS_LIMITS.resultMaxChars = 3000`**：检索工具**自己**的载荷预算。它不是平台硬上限——线上路径（`runToolBatch` 加信封、`tool/result` 落库）都**不截断**载荷；3,000 是工具主动收口，理由是「检索给的是线索，正文靠 `read_other_article_section`」，一次塞满反而挤掉真正的问题上下文。
- **`AGENT_STEP_LIMITS.toolResultMaxChars = 4000`**：另一处常量，给两个读小节工具定**单次窗口**（`sliceSectionWindow`，与轨迹落库同一个数）；超长小节靠入参 `offset` 续读，所以它不再是「读不全」的硬边界（2026-11-17）。它不是 `search_article_snippets` 的硬闸，检索的 3,000 在注释里引用它，只是取一个「低于其他工具上界」的参照。

「5 × 400 = 2,000 片段 + 标签脚注 ≈ 3,000」是**事后核对**，不是当初定 3,000 的推导。要改这两个值，改的是**展示预算**，不影响切块与向量；代价是多花给模型的 token。

### 7.4 工具声明与纪律

```ts
export const searchArticleSnippetsDeclaration: AgentToolDeclaration = {
  type: 'function',
  function: {
    name: SEARCH_ARTICLE_SNIPPETS_TOOL_NAME,            // 'search_article_snippets'
    description:
      '在**本站其它已发布文章**里按关键词检索，返回命中的小节标题与原文片段（每条带文章 id）。' +
      '当答案可能不在当前文章里时使用；传短语比传整句有效。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '检索内容，2~80 字；可以是短语，也可以是一句短问句。',
        },
        limit: {
          type: 'integer',
          description: '返回条数，1~5，默认 5。',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
};
```

`usageGuide`（渲染进「可用工具」段落）：

```text
在**本站其它文章**里检索。当前文章的内容用 read_current_article_section，不要用本工具。
检索只回「小节块 + 片段」，不是完整正文；需要细节时用 read_other_article_section（文章 id 与叶子小节名都在结果里）。
同一个问题不要用不同措辞反复检索；若返回「今日站内检索额度已用完」，不要重试，按已有信息作答并说明。
```

- `quotaExhaustedFootnote` 不变：额度用尽仍是降级，不重试。
- **`AGENT_TOOL_ENTRIES` 的顺序是缓存契约**：它决定请求体里 `tools` 的字节顺序；这次只改 `search_article_snippets` 的内容，不要把三个工具重新排序。
- 工具声明与执行必须同源：声明里写了 `query` / `limit`，`parseSearchArticleSnippetsArguments` 就只认这两个；多给的键忽略，不因此报错。

---

## 8. 配置与密钥

### 8.1 存储

`Setting` 表，键 `ask_rag_embedding`，值：

```json
{
  "enabled": true,
  "provider": "dashscope",
  "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings",
  "model": "text-embedding-v4",
  "dimensions": 1024,
  "apiKeyEnc": "k1:<iv>:<tag>:<密文>",
  "updatedAt": 1760000000000
}
```

- `apiKeyEnc` 复用 `src/agent/models/apiKey.ts` 的 `sealModelKey` / `openModelKey` / `maskModelKey`（AES-256-GCM，主密钥 `ASK_MODEL_SECRET`）。
- **不新增环境变量**：本仓的高压线是「模型 Key 只走 `apiKeyEnc`」，`apiKeyEnv` 那种双通道 2026-10-11 已删，不能借 RAG 复活。
- `baseUrl` 可选，默认北京地域的兼容端点；新加坡 / 专属 Workspace 的 Key 必须填对应 host，否则 401/404。`rag.ts check` 会显式区分「Key 错」与「host 错」。
- `provider` 目前只认 `dashscope`；未知值直接拒绝保存，避免「配置看起来成功、实际没有实现」。
- **必须同步改 `scripts/model-keys.ts`**：现有轮换 / 体检脚本只扫描 `AskFreeModel.apiKeyEnc`（`scripts/model-keys.ts:132`）。RAG 的密文放在 `Setting` 里，轮换脚本若不认识它，删掉 `ASK_MODEL_SECRET_PREV` 后就会解不开。改法：在 check / prepare / reseal / finish 四处把 `ask_rag_embedding` 与模型池一起处理。

**轮换 Key 不需要重建索引**：换的只是密文，向量输入文本、模型、维度都没变，`TextEmbedding` 里的向量仍然有效。轮换后跑一次 `rag.ts check` 确认能解密、能调通即可。

### 8.2 接口

全部走 `getAdminUser()`；非管理员 403。路径都在 `/api/admin/ask/embedding` 下。

| 方法 | 路径 | 行为 |
|---|---|---|
| `GET` | `/api/admin/ask/embedding` | 返回配置（**Key 只回掩码**）+ 索引状态：`enabled / provider / baseUrl / model / dimensions / apiKeyMasked / chunks / vectorizedChunks / missingVectors / staleArticles` |
| `PUT` | `/api/admin/ask/embedding` | 保存配置；`apiKey` 空 = 不改；返回 `{ ok, requiresFullReindex }` |
| `POST` | `/api/admin/ask/embedding/check` | 解密 Key + 调一句测试文本（5 秒超时）；返回 `{ ok, model, dimensions, latencyMs }` 或分类错误 |
| `POST` | `/api/admin/ask/embedding/reindex` | 只提交 `published = true AND ragIndexBuildHash IS NULL` 的文章；返回 `{ ok, submitted }`，实际工作在 `after()` 里跑 |

`PUT` 的校验：

- `provider` 只认 `dashscope`；未知值拒绝保存；
- `model` 必须在已知模型表里（当前 `text-embedding-v4` / `text-embedding-v3`）；
- `dimensions` 必须是该模型允许集合中的整数（v4：`2048/1536/1024/768/512/256/128/64`；v3：`1024/768/512/256/128/64`）；
- `baseUrl` 可空；非空必须是 `https://` 开头的合法 URL；
- `enabled` 必须是 boolean；
- 未声明的字段直接忽略，不因此报错。

`requiresFullReindex` 的判据：

```text
model 变了 || dimensions 变了 || (之前没有 Key，这次第一次配上 Key)
```

只改 `enabled` / `baseUrl` / Key 不需要全量重建；改 `model` / `dimensions` 必须。

`check` 的错误分类（不要把上游原始报文回给前端）：

| 分类 | 含义 |
|---|---|
| `key_invalid` | 401 / 403：Key 错或地域不对 |
| `host_unreachable` | DNS / 连接失败：`baseUrl` 错 |
| `timeout` | 5 秒内没返回 |
| `bad_response` | 条数 / 维度不符，或 200 里带错误体 |

`reindex` 为什么用 `after()`：管理员点一下按钮，不应该让 HTTP 请求等几十秒；返回提交数量，前端提示「已提交」，状态在卡片里刷新。

### 8.3 后台 UI

在 `src/components/admin/managers/AskAdminManager/` 下加一张卡片（与 `AskAccessCard` 同级）：

| 区块 | 内容 |
|---|---|
| 配置状态 | 启用 / provider / model / dimensions / `baseUrl` / Key 掩码 |
| 连通性 | 「测试连接」按钮 → `rag.ts check` 的等价逻辑：解密、调一句测试文本、显示模型 / 维度 / 耗时 |
| 索引状态 | 块数 / 已向量化块数 / 待向量化块数 / 待重建文章数 |
| 最近错误 | 只显示**分类**（Key 无效 / host 错 / 超时 / 维度不符），不显示上游原始报文 |
| 操作 | 保存；测试连接；重建待索引文章（stale）；全量重建（二次确认） |

- 编辑弹层：Key（write-only，留空 = 不改）、模型、维度、`baseUrl`。
- 换模型 / 维度时明确提示：**旧向量不能复用，必须全量重建**（CLI `rag.ts reindex --all`）。
- 关闭 `enabled` 只停用查询向量，**不删块、不删向量**；重新打开即可恢复，不需要重建。
- 接口永不返回明文 Key；日志不打印 Key；上游错误只保留错误码/分类。

---

## 9. 降级与错误

### 9.1 查询时（降级，不报错）

| 条件 | 行为 | 脚注 |
|---|---|---|
| 配置缺失 / `enabled: false` | 纯关键词 | 「语义检索尚未启用」 |
| 查询向量超时 / 5xx | 直接纯关键词（3 秒超时，不重试） | 「本次仅按关键词匹配」 |
| 查询向量 429 | 纯关键词；进入 30 秒冷却 | 同上 |
| 查询向量 401 / 403 | 纯关键词；进入 5 分钟冷却 | 同上（不把上游错误文本外传） |
| 缓存行 `model` / `dimensions` 与配置不符 | 跳过该向量 | 无（这是待重建状态） |
| 全部块都没有向量 / 全部低于相似度下限 | 纯关键词 | 无（正常中间态） |
| 两路都空 | `status: 'ok'`、空载荷 | 「站内没有匹配的已发布文章」 |
| 数据库读失败 | `status: 'error'`、`tool_failed` | 与现在一致，不泄露内部错误 |

**冷却（circuit breaker）**：进程内 `Map<供应商, 截止时间>`；401/403 → 5 分钟，429 → 30 秒。冷却期内直接跳过向量通道，不再打 API——否则每次检索都会先 timeout 一次，用户白等。PM2 单实例，进程内状态够用；重启后最多再试一次。

### 9.2 建索引时（不阻塞发布）

| 条件 | 行为 |
|---|---|
| 单批超时 / 5xx | 重试一次（500ms 抖动）；仍失败 → 该批块保持 `embeddingHash = null`，继续下一批 |
| 429 | 按 `Retry-After`（没有则 500ms）退避重试一次；仍失败 → 该批 null |
| 401 / 403 | **立即中止本次向量化**，不逐批重试；块保留 null；后台状态显示 Key 无效 |
| 响应形状 / 维度不符 | 整批判失败，不写入这一批的任何向量 |
| 缓存查询失败 | 中止向量化（**不绕过缓存直接 embed**，否则重复付费）；块保持 null |
| 数据库写失败 | `runWithWriteRetry`；仍失败 → 块 null，下次 `fillMissingEmbeddings` 补 |
| 进程崩 / `after` 丢失 | 块与 hash 状态如实保留；`reindex --stale` / `fill-missing` 兜底 |

**关键点**：建索引失败**不影响 `ragIndexBuildHash`**——它表示「块文本与当前正文一致」，不表示「向量齐全」。`stats` 里单独统计「待向量化块数」。

**「没命中」不是错误**：保持现有语义，标 `ok` 而不是 `error`，避免「连续工具失败」护栏提前收轮。

---

## 10. 性能与成本

| 项 | 当前规模（8 篇 / ~40 块） | 放大到 1,000 篇 / ~10,000 块 |
|---|---|---|
| 向量存储（1024 维 Float32） | ~100 KB | ~41 MB |
| 一次查询的余弦计算 | 2.5 万次乘加（微秒级） | ~1,000 万次（约 10ms） |
| 关键词候选召回 | FTS5 读 posting list，40 块可忽略 | 只读查询词的 posting list，不随总块数线性增长 |
| 关键词覆盖过滤 | 最多 50 条候选 × 16 token | 同左（K 固定，不随总块数增长） |
| 查询 embedding 网络 | 100~400ms（唯一新增的等待） | 同左 |
| 全站重建一次 | 约 2 万 token ≈ 0.01 元 | 约 800 万 token ≈ 4 元 |
| 单次检索的向量成本 | 约 20 token ≈ 0.00001 元 | 同左 |

结论：**关键词通道已经不再随块数线性扫描；向量通道仍是 JS 暴力余弦全扫（D3）**。所以“整条链路都不随块数增长”还不成立——下一步要换的是 `VectorIndex`，不是 BM25。

`sqlite-vec` 要付出的是：

1. 原生扩展二进制（平台相关，部署机必须装对）；
2. `node:sqlite` 第二个连接（Node 22 仍是 experimental，且要 `allowExtension`）；
3. `vec0` 虚拟表 Prisma 管不了，迁移与 schema 出现第二个真源；
4. 块表与向量表双写的一致性维护。

这四条成本换来的收益在 25 个块上是零。**把 `VectorIndex` 定义成一个接口**（`search(queryVector, topK): Array<{chunkId, score}>`），本期实现 `bruteForceVectorIndex`；将来语料过 2 万块或查询 P95 超过 50ms，再加 `sqliteVecIndex`，调用方不改。

> 如果将来上 `sqlite-vec`：向量仍以 BLOB 存在 `TextEmbedding`（真源），`vec0` 只作派生索引；重建命令从 BLOB 全量灌入，不与业务写入同事务。

---

## 11. 运维脚本（`scripts/rag.ts`）

| 命令 | 作用 |
|---|---|
| `pnpm exec tsx scripts/rag.ts check` | 读配置、解密 Key、向量化一句测试文本，打印模型 / 维度 / 耗时；不打印 Key |
| `pnpm exec tsx scripts/rag.ts reindex --stale` | 重建 `published = true AND ragIndexBuildHash IS NULL` 的文章 |
| `pnpm exec tsx scripts/rag.ts reindex --changed` | 逐篇比较库里的 `ragIndexBuildHash` 与当前算出的值，只重建不一致的文章（改切块/切词规则后用这个） |
| `pnpm exec tsx scripts/rag.ts reindex --all` | 全量重建（换模型 / 维度后必须带 `--force`） |
| `pnpm exec tsx scripts/rag.ts ensure-fts` | 幂等创建 `chunk_fts` 与删除触发器；干净库 / 回滚后跑一次 |
| `pnpm exec tsx scripts/rag.ts drop-fts` | 生成下一笔 Prisma migration 前删除 FTS 表与触发器，避免 `migrate dev` 报 drift |
| `pnpm exec tsx scripts/rag.ts verify` | 只报告：哪些文章的 `ragIndexBuildHash` 与当前 `indexSignature + 内容` 不一致；块数、`chunk_fts` 行数与 token 串是否一致（不写库） |
| `pnpm exec tsx scripts/rag.ts fill-missing` | 只补 `embeddingHash IS NULL` 的块：先查 `TextEmbedding`，命中只补链接，未命中才调 API；**不重建块** |
| `pnpm exec tsx scripts/rag.ts cache --prune` | 删除「没有任何块引用、且超过 30 天」的 `TextEmbedding` 行；不动仍被引用的行 |
| `pnpm exec tsx scripts/rag.ts stats` | 文章数 / 块数 / FTS 行数 / 已向量化块数 / 缓存行数 / 待重建数 |
| `pnpm exec tsx scripts/rag.ts eval` | 跑固定查询集，打印 top-5 与两路原始分数（用于校准 `minVectorSimilarity`） |

`scripts/rag.ts` 与在线服务共用 `src/agent/rag/`，不复制算法。

#### 操作手册

| 场景 | 步骤 |
|---|---|
| 首次部署 | 迁移 → `rag.ts ensure-fts` → 后台填 Key / 模型 / 维度 → `rag.ts check` → `rag.ts reindex --all` → `stats` 确认「已向量化块数 = 块数」且 FTS 行数 = 块数 |
| 换模型 / 维度 | 后台改配置（保存前提示需全量重建）→ `rag.ts verify` 应报告全部文章 → `rag.ts reindex --all` → `stats` |
| 改切块 / 切词规则 | 改代码 → `rag.ts verify` 报告全部文章 → `rag.ts reindex --changed` |
| 轮换 `ASK_MODEL_SECRET` | `pnpm model-keys:rotate`（已纳入 RAG 密文）→ `rag.ts check`；**不需要 reindex** |
| embedding 服务恢复后 | `rag.ts fill-missing`；命中缓存只补链接，不重复付费 |
| 缓存膨胀 | `rag.ts cache --prune`（只删无引用且超过 30 天的行） |
| 发布后搜不到 | 看 `stats` 的待重建数 → `reindex --stale` → 查 `after()` 回调日志 |
| 查询总是退纯关键词 | `rag.ts check` 看 Key / host；看是否处于 401/403 冷却；`stats` 看是否「全部块无向量」 |

---

## 12. 安全与注入

- **草稿隔离**：切块输入、向量输入、词频都只取 `Article.content`；任何路径都不读 `draftContent`。`published = false` 的文章在检索查询里有硬条件。
- **信封不变**：检索结果仍由 `agentLoop.ts` 的 `wrapUntrustedContent` 包住；标题 / 小节名 / 片段都是文章数据，进 `content`。条数、降级、截断说明是我们的话，进 `footnote`，且**不插入任何外部字符串**。
- **Key 不回显**：接口只回掩码；日志不打印 Key。
- **外发内容边界**：只把已发布正文与查询文本发给阿里云；不把会话历史、用户身份、`draftContent` 发出去。
- **查询文本可能含用户原话**：与现有 LLM 调用同等级别，不额外扩大暴露面。

---

## 13. 实施顺序与验收（三阶段 · 每阶段可交付）

### 13.0 总览

| 阶段 | 阶段交付物 | 可以独立上线 | 不通过时 |
|---|---|---|---|
| **1. 块 + BM25** | 用 FTS5 候选 + `bm25()` 替换旧字符串检索 | 是（完全不需要 embedding） | 先修切词 / 切块 / 候选 K，不进入阶段 2 |
| **2. 向量 + 混合** | 语义增强 + 后台配置 | 是（`enabled: false` 即回纯关键词） | 关掉向量，保留阶段 1 |
| **3. 运维收口** | 可重建、可轮换、可回滚、有文档 | 是（生产上线） | 回滚到阶段 2 行为 |

阶段内按**里程碑** review；每个里程碑结束都应能跑对应验收，不把问题留到阶段末。每个阶段结束都是一个可独立验收、可独立上线的交付物。

---

### 阶段 1：块 + BM25（可上线交付）

**阶段交付**：`search_article_snippets` 用「块 + BM25」替换旧的字符串匹配；不需要 Key、不调 embedding。

#### 1.1 切词与切块纯函数

| 项 | 内容 |
|---|---|
| 文件 | `tokenize/tokenize.ts`、`tokenize/lexicon.ts`、`chunking/blocks.ts`、`chunking/imagePlaceholder.ts`、`chunking/breadcrumb.ts`、`chunking/chunkSection.ts`、`shared/types.ts`、`indexing/signatureSamples.ts` |
| 交付 | `tokenize` 与 `buildChunks` 可独立运行；固定样本输出稳定；图片 URL 不进块文本 |
| 验收 | `部署事故` = `部署, 事故`（无 `署事`）；`前缀缓存怎么实现` 无 `存怎/么实`；`服务器` = `服务, 务器`；`数据库写锁` 在领域词表下 = `数据库, 写锁`；`锁` 为空走兜底；`agent-harness-sse` → 17 块；1.1 节 1 块（1,005）、二 1 块（1,380）、2.2 节 1 块（5,642）、2.3 节 3 块；全站 40 块；最长 ≤ 6,500；H4 不单独成节；2.2 的 `headingPath` 正确；图片 alt 保留、URL 不出现、代码块内不替换 |
| Review 重点 | 未识别段边界、词尾补一个 bigram、停用词最小集、代码块/表格独立阈值、图片占位符、小块合并、面包屑栈（空小节也要入栈） |

#### 1.2 排序与结果纯函数

| 项 | 内容 |
|---|---|
| 文件 | `retrieval/coverage.ts`、`retrieval/fusion.ts`、`retrieval/mmr.ts`、`retrieval/candidates.ts`、`retrieval/ranking.ts`、`retrieval/searchResult.ts`、`shared/limits.ts` |
| 交付 | 给定手写块集合，覆盖过滤 / 融合 / 去重 / 装配可跑；不碰数据库；关键词分数由 FTS5 `bm25()` 提供 |
| 验收 | 覆盖下限生效（查询 ≥2 token 只命中 1 个 → 不进；1 token 查询至少命中 1 个）；min-max 全相等 → 1；先过滤再归一化；MMR 在「两条几乎相同 + 一条不同」里选不同的那条；同节上限 2；片段围绕命中的 token 开窗；总载荷 ≤ 3,000 |
| Review 重点 | `Object.hasOwn` 覆盖计数、单路权重 1.0、MMR 只用正文 token、结果带文章 id、只展示叶子 heading |

#### 1.3 表与索引写入（无向量）

| 项 | 内容 |
|---|---|
| 文件 | `prisma/schema.prisma` + 迁移、`indexing/ftsSchema.ts`、`shared/store.ts`、`indexing/signature.ts`、`indexing/indexArticle.ts`、`indexing/reindex.ts`、`indexing/reindexLock.ts`、`chunk_fts` bootstrap；`scripts/rag.ts` 的 reindex / stats / verify / ensure-fts / drop-fts |
| 交付 | `reindex --all` 能把已发布文章写成块、词频与 `chunk_fts`；`verify` 能报告哈希、块数、FTS 行不一致；**`embeddingHash` 全部为 null，不调 API** |
| 验收 | `agent-harness-sse` 17 块、全站 40 块写入且 `chunk_fts` 行数一致；再跑一次 reindex 0 次写入；改一个切块常量 → `verify` 报告全部文章；快照校验能挡住「重建中又保存」；草稿保存不进链路；空小节不建块但进面包屑栈；干净库跑完迁移/`ensure-fts` 后 FTS 可查询 |
| Review 重点 | schema、FTS5 bootstrap、事务、签名/样本、快照校验、串行锁、`createMany` 规避、CRLF 归一、FTS 行删除 |

#### 1.4 工具接线与发布触发（阶段交付）

| 项 | 内容 |
|---|---|
| 文件 | `retrieval/loadChunks.ts`、`retrieval/keywordIndex.ts`、`retrieval/coverage.ts`、`retrieval/retrieveChunks.ts`、`tool/searchArticleSnippets.ts`、`tool/registry.ts`、`tool/index.ts`、`driver/loopDriver.ts`、`api/admin/articles/route.ts` / `[id]/route.ts` 的触发 |
| 交付 | `search_article_snippets` 走 FTS5 候选 + `bm25()`；发布/更新发布触发重建；草稿保存不触发；取消发布删块与 FTS 行；当前文章结果层排除；声明先写「关键词检索」 |
| 验收 | dev server 手工问一个跨文章问题：模型调用 `search_article_snippets` → 返回小节（含文章 id）→ `read_other_article_section` 读全；真实问题抽样看 FTS5 top-5；全程 0 次 embedding API；指纹/额度不变；`AGENT_TOOL_ENTRIES` 顺序不变；1 token 查询可单命中，2+ token 查询只命中 1 个不返回 |
| Review 重点 | `RagStore` 注入、FTS5 查询转义、`-bm25()` 符号、覆盖下界、触发字段判定、`after()` 异常、错误边界、结果载荷与脚注 |

---

### 阶段 2：向量 + 混合（可上线交付）

**阶段交付**：在阶段 1 上增加向量通道与后台配置；`enabled: false` 时可完全退回阶段 1 行为。

> **一次性预期**：索引签名从「无 model/dimensions」变成 `text-embedding-v4/1024`，`verify` 会报告全部文章不一致；跑一次 `reindex --changed` 即可。

#### 2.1 配置与 HTTP 客户端

| 项 | 内容 |
|---|---|
| 文件 | `embedding/modelCatalog.ts`、`embedding/config.ts`（读取/校验/解密）、`embedding/dashscopeClient.ts` |
| 交付 | `rag.ts check` 可跑；配置校验、加解密、错误分类可用；不写块 |
| 验收 | check 返回 1024 维；非法 model/dim 被拒；401 / host / timeout / bad_response 四类区分；日志无 Key |
| Review 重点 | Key 不进日志/响应、维度表、超时（索引 8s / 查询 3s）、响应 `index` 排序与维度校验 |

#### 2.2 向量化与缓存写入

| 项 | 内容 |
|---|---|
| 文件 | `embedding/input.ts`、`embedding/signature.ts`、`embedding/embedder.ts`、`embedding/embedChunks.ts`、`indexing/indexArticle.ts`（接向量）、`indexing/fillMissingEmbeddings.ts`；`scripts/rag.ts` 的 fill-missing / cache |
| 交付 | `reindex --all` 写向量；缓存命中只补链接；失败留下 null 不影响关键词通道 |
| 验收 | 已向量化块数 = 块数；第二次 0 次 API；只改一节只重算改动块；断网/错 Key 块仍写入；401 立即中止；`fill-missing` 在缓存命中时 0 次 API；换模型旧向量被过滤 |
| Review 重点 | 写缓存与回填链接两步分开、upsert `update: {}`、部分批次失败、模型/维度过滤、停止条件 |

#### 2.3 向量检索与融合接线

| 项 | 内容 |
|---|---|
| 文件 | `embedding/providerHealth.ts`、`retrieval/vector.ts`、`retrieval/loadChunks.ts`（载向量）、`retrieval/retrieveChunks.ts`（关键词 `keywordIndex` + 向量两路）、`retrieval/fusion.ts` / `mmr.ts`（已存在）；`providerHealth` 接入查询 |
| 交付 | 混合检索可用；向量不可用自动退纯关键词；阈值/权重可调 |
| 验收 | `eval` 的 recall@5 / MRR 相比阶段 1 有提升；站外问题在阈值下返回空；坏 Key 3 秒内退纯关键词；连续失败命中冷却；维度不匹配只过滤；同 query 结果确定 |
| Review 重点 | 阈值在归一化之前、单路权重 1.0、融合与 MMR 权重分离、向量关闭时结果不回退 |

#### 2.4 后台配置入口（阶段交付）

| 项 | 内容 |
|---|---|
| 文件 | `api/admin/ask/embedding/route.ts`、`check/route.ts`、`reindex/route.ts`、`EmbeddingSettingsCard/index.tsx` + `.module.css`、`AskAdminManager/index.tsx` |
| 交付 | 管理员可保存配置、测试连接、重建待索引；Key 只显示掩码 |
| 验收 | 保存/测试/重建通过；`apiKey` 空 = 不改；非法维度 400；换模型/维度 `requiresFullReindex = true`；重建接口立即返回、`after()` 执行；四个接口非管理员 403；客户端不 import 服务端模块 |
| Review 重点 | 鉴权、校验、`after()`、客户端边界、掩码、状态卡片数据 |

---

### 阶段 3：运维收口（可上线交付）

**阶段交付**：能重建、能补向量、能换模型、能轮换 Key、能回滚，文档齐全。

#### 3.1 签名与重建运维命令

| 项 | 内容 |
|---|---|
| 文件 | `scripts/rag.ts` 的 verify / reindex --changed / cache --prune；`indexing/signature.ts` 收口 |
| 交付 | 改规则后能机械地发现并只重建不一致文章；缓存可清理 |
| 验收 | 改切块常量/停用词 → `verify` 报告全部；`reindex --changed` 只重建这些；只改注释 → 0 篇；`cache --prune` 不删仍被引用的行 |
| Review 重点 | 比较逻辑只读、输出可读、不会误写、签名对无关改动稳定 |

#### 3.2 密钥轮换与后台状态

| 项 | 内容 |
|---|---|
| 文件 | `scripts/model-keys.ts`、后台卡片状态、`providerHealth` 收口 |
| 交付 | `ASK_MODEL_SECRET` 轮换包含 RAG 密文；后台能看到块数/向量数/待重建/最近错误 |
| 验收 | `check` / `prepare` / `reseal` / `finish` 四阶段都能处理 `ask_rag_embedding`；轮换后 `rag.ts check` 通过且**不需要重建**；后台只显示分类错误 |
| Review 重点 | 四个阶段都覆盖、旧密钥窗口、明文不外泄、状态统计正确 |

#### 3.3 文档、回填与回滚（阶段交付）

| 项 | 内容 |
|---|---|
| 文件 | 本文、`index.md`、`AGENTS.md`、seed 说明、临时验证脚本清理 |
| 交付 | 首次部署/换模型/改规则/轮换/恢复/回滚都有可执行步骤 |
| 验收 | 无 Key 新环境 → 纯关键词；配 Key → `reindex --all`；关 `enabled` → 回纯关键词；回滚到 RAG 前代码后新表残留无害；回阶段 1 仍读 `chunk_fts`；旧 `rankSections` / 临时验证脚本已删除；文档无过时陈述 |
| Review 重点 | 文档与代码一致、清理彻底、回滚路径真实可走 |

---

## 14. 风险与边界

### 14.1 检索质量（最高风险）

| 风险 | 影响 | 处置 | 残留 |
|---|---|---|---|
| **只有 8 篇已发布文章，效果无法被证明** | 很可能花大力气做出一个「理论上更好、实测没提升」的检索 | 阶段 1 先上「块 + BM25」，用真实问题对比旧检索；确认有提升后，阶段 2 再加向量 | 在真实内容积累前，任何调参都只是猜 |
| `docs/` 实验语料不是博客正文 | 结论可能不迁移 | 所有阈值/权重在真实文章上重跑 `rag.ts eval` | 真实语料仍少 |
| `minVectorSimilarity` 校准不足 | 无关问题也返回 / 相关问题被拦 | eval 打印站内/站外余弦分布；阈值进配置 | 分布随语料漂移 |
| 融合 0.7/0.3、MMR 0.7/0.3 不是最优 | 排序偏向量或偏关键词 | 权重独立常量化；eval 对比 0.6/0.4、0.7/0.3、0.8/0.2 | 小语料上差异可能不显著 |
| 1,200 / 6,000 是启发式 | 某些文章切得好、某些切得差 | 常量可调；`read_other_article_section` 兜底 | 无法对每篇都最优 |
| 残余废词 `库写` / `器限` | 单个废词把无关块带进候选 | 覆盖下界 + 小领域词表 + 融合权重 | 不能归零 |
| 2-token 下界过严 | 两个词只命中一个的相关块被丢掉 | 只对 ≥2 token 查询生效；1 token 查询仍允许单命中；用 eval 看 recall | 短查询的召回会牺牲一部分 |
| FTS5 分词口径不一致 | FTS 命中但 `termFrequency` 没有该键，覆盖下界误杀；或反过来漏召回 | 写入前用同一个 `tokenize`；`unicode61 remove_diacritics 0`；样本逐 token 验证 | 依赖样本覆盖所有 token 形态 |
| FTS5 的 idf 与旧 JS 公式不同 | 排序变化、融合权重失准 | 阶段 1 用真实问题抽样；eval 重校准 0.7/0.3 | 小语料上差异可能不显著 |
| 当前文章仍参与 FTS5 统计 | 排除当前文章后，其余块的 idf/avgdl 仍受它影响 | 结果层过滤；eval 观察；必要时再上 B | 当前语料该篇占 17/40，偏差不可忽略 |
| 代码块向量被 JSON/代码淹没 | 语义命中弱，只靠 BM25 | BM25 精确匹配；eval 观察代码类问题 | 代码语义检索本身是弱项 |
| 排除当前文章可能漏掉最佳答案 | 模型说「站内没有」而当前文章就有 | 当前文章有 `read_current_article_section`；页面上下文也在 | 跨节问题可能绕远 |
| 改标题导致整篇重算向量 | 一次发布多花几毛钱 | 缓存只对未改动的块生效；可接受 | 标题是语境的一部分，无法免费 |

### 14.2 一致性与并发

| 风险 | 影响 | 处置 | 残留 |
|---|---|---|---|
| 两次发布 / 内容更新与异步重建并发（不是草稿保存） | 旧内容的块被写回、hash 被置上 | 事务内快照校验 + 同文章 Promise 串行 + 条件更新链接 | 脚本与服务并发时仍可能重复付费 |
| `after()` 在进程重启时丢失 | 文章暂时搜不到 | `ragIndexBuildHash = null` 是显式待重建标记；`reindex --stale` | 需要人/定时任务触发 |
| 进程内互斥不跨实例 | 多实例部署时重复重建 | 当前 PM2 单实例；扩容时改用 DB 锁 | 扩容前必须补 |
| 重建中改配置 | 旧模型向量被写入 | 重建开始时读一次配置；换模型提示全量重建；`verify` 发现 | 管理员操作顺序错误仍可能白跑一次 |
| 直接改库 / Prisma Studio | 索引与正文不一致 | `rag.ts verify` 逐篇比对 | 不会自动发现，靠人跑 |
| CRLF 与 LF 的差异 | 只改换行也触发重建 | 哈希前把 `\r\n` 归一成 `\n` | 其他空白差异仍会触发 |
| 链接回填晚于块被删 | 旧链接复活 | `UPDATE ... WHERE id = ? AND embeddingHash IS NULL` | 无 |
| `chunk_fts` 与 `ArticleChunk` 不同步 | FTS 命中已删块 / 漏掉新块 | 同事务写；取消发布/删除显式删 FTS；`AFTER DELETE` 触发器兜底；`verify` 比对行数 | 直接改库仍可能漂移 |
| 重建事务里 FTS 写入失败 | 块与索引一半新一半旧 | 与块写同一事务；失败整笔回滚 | SQLite 锁冲突会重试 |

### 14.3 外部依赖与成本

| 风险 | 影响 | 处置 | 残留 |
|---|---|---|---|
| DashScope 不可用 | 语义通道关闭 | 3 秒超时直接退纯关键词；建索引重试一次；块先写入 | 纯关键词时同义改写召回差 |
| 429 / 限流 | 建索引部分失败、查询退化 | 30 秒冷却；按批失败；`fill-missing` 重试 | 高峰期仍可能多批失败 |
| 价格 / 模型下架 | 成本或可用性变化 | 模型进配置；v3/v4 可切 | 换模型必须全量重建 |
| 地域 / `baseUrl` 配错 | 401/404 | `check` 区分 `key_invalid` 与 `host_unreachable` | 管理员要自己知道 Key 属于哪个地域 |
| 签名抖动导致全量重建循环 | 反复烧钱 | 签名来自参数 + 行为样本，稳定；不自动重建；`verify` 先看 | 样本漏覆盖时可能漏重建 |
| 查询 embedding 延迟 | 每轮多 100~400ms | 3 秒超时、无重试；每日 50 次上限 | 模型多次调用仍会叠加 |
| Key 轮换漏掉 RAG 密文 | 旧主密钥删除后解不开 | `model-keys.ts` 四个阶段纳入 `ask_rag_embedding` | 脚本改动必须同步测试 |

### 14.4 安全

| 风险 | 影响 | 处置 | 残留 |
|---|---|---|---|
| 草稿泄露 | 未发布内容被检索/外发 | 切块与查询只读 `Article.content`；`published: true` 硬条件；取消发布同事务删块 | 代码写错一处就可能漏，需 review |
| 检索内容提示注入 | 文章里的指令影响模型 | 现有不可信信封；载荷与脚注分栏；围栏外只放我们的字面量 | 模型仍可能被内容影响，无完美防御 |
| Key 泄露 | 站点资源被盗用 | AES-256-GCM；接口只回掩码；日志不打印；客户端不 import 服务端模块 | 管理员终端/浏览器侧仍可能泄露 |
| `baseUrl` SSRF | 管理员把请求指向内网 | 仅管理员可改；强制 `https://`；可选 host allowlist | 管理员本身是可信角色 |
| 管理接口漏鉴权 | 非管理员改配置 | 四个路由统一 `getAdminUser()` | 新增路由要复查 |

### 14.5 运维与回滚

| 风险 | 影响 | 处置 | 残留 |
|---|---|---|---|
| 发版后忘记重建 | 检索用旧块 | `verify` 报告；启动日志打印待重建数；后台卡片显示 | 仍需要人执行命令 |
| 没有指标系统 | 静默退化 | `stats` + 后台卡片 + 分类日志 | 无告警 |
| seed 后没建索引 | 新环境搜不到 | 操作手册写明；`stats` 可见 | 靠流程 |
| 回滚代码 | 新表/列残留 | 回 RAG 前代码不读新表；回阶段 1 仍读 `chunk_fts`；回滚迁移需备份 | 迁移回滚会丢索引（可重建） |
| 备份 / 恢复 | 向量、块、FTS 丢失 | 都在同一个 SQLite；恢复后 `ensure-fts` + `reindex --stale` / `fill-missing`；`chunk_fts` 可全量重建 | 恢复期间检索退化 |
| 没有测试框架 | 回归靠人 | 纯函数验证脚本 + 阶段验收；切词/切块/BM25/融合各自可单测式打印 | 端到端仍靠手工 |
| 迁移时 dev server 在跑 | `database is locked` | 迁移前停 dev server；备份 | 无 |
| 部署机 SQLite 未启用 FTS5 | `CREATE VIRTUAL TABLE` / `MATCH` 直接失败 | 部署验收先跑 `rag.ts ensure-fts` / `check` | 需要换引擎或换索引实现 |
| FTS 表触发 `migrate dev` drift | 生成下一笔迁移时 Prisma 想 drop FTS | FTS 不放进 migration；迁移前 `rag.ts drop-fts`，迁移后 `ensure-fts` | 忘了执行会看到 drift 提示 |

### 14.6 规模与复杂度

| 风险 | 影响 | 处置 | 残留 |
|---|---|---|---|
| JS 暴力余弦到上限 | 查询 P95 上升 | 20,000 块或 50ms 时换 `VectorIndex` 实现 | 换实现前需压测 |
| `TextEmbedding` 无限增长 | 库变大 | `cache --prune`；只删无引用且 >30 天 | 需要定期跑 |
| `termFrequency` JSON 变大 | 1 万块约 40MB | 当前规模可接受；它只给覆盖下界，不承担打分 | 未来若去掉需重定覆盖规则 |
| `chunk_fts` 额外存储 | tokens 串与 FTS 索引占空间 | 派生索引，可重建；`cache --prune` 不涉及它；重建时 `optimize` | 语料翻倍时磁盘同步增长 |
| 超长文章重建事务过大 | SQLite 参数/事务上限 | 当前最长 17 块；超长时改分批插入 | 未在超长内容上验证 |
| 设计对 40 块偏重 | 维护成本 > 收益 | **分期上线**：先 FTS5 关键词，再向量；`enabled` 开关；不自动重建 | 仍需维护两套逻辑一段时间 |
| 两份真源（正文 / 块） | 不一致 | `ragIndexBuildHash` 不变量 + `verify` | 直接改库仍会漂移 |
| Float32 端序 / BLOB 损坏 | 余弦算错 | 同平台运行；校验维度；读取时复制对齐 | 跨架构拷贝数据库会坏 |

### 14.7 具体集成坑（实施时逐条对）

1. min-max 全相等必须返回 1；`(x-min)/(max-min || 1)` 会返回 0。
2. 先过滤零分/低分，再归一化。
3. `Object.hasOwn`，不要用 `token in termFrequency`。
4. Float32 `Buffer` 的 `byteOffset` 不保证 4 字节对齐，读取时复制。
5. SQLite 子表不用 `createMany`，用嵌套 `create`。
6. `after()` 回调内部必须 `try/catch`。
7. `AGENT_TOOL_ENTRIES` 顺序是缓存契约，不要重排。
8. 后台卡片是客户端组件，不能 import `prisma` / `apiKey.ts` / `rag/**`。
9. 结果必须带文章 id；只展示叶子 `heading`，不展示 `headingPath`。
10. 查询 embedding 3 秒不重试；建索引 8 秒重试一次。
11. Prisma 属性名是 `articleChunk` / `textEmbedding` / `setting`。
12. 哈希前把 `\r\n` 归一成 `\n`，避免只改换行就重建。
13. `chunk_fts` 的 `tokens` 必须由同一个 `tokenize` 生成；`unicode61` 只做空格切分，`remove_diacritics 0` 与我们的归一化对齐。
14. `bm25()` 返回负分；进融合前必须 `-bm25()` 转成正分，排序用 `keywordScore DESC`。
15. 2-token 查询用 `"a" AND "b"`；≥3 token 用 `OR` + 回表 2-token 下界；1 token 查询不能要求 2。
16. `chunk_fts` 与块同事务写；取消发布/删除显式删 FTS；`AFTER DELETE ON ArticleChunk` 触发器兜底；`verify` 比对行数。
17. `chunk_fts` 不进 `schema.prisma`，也不进 Prisma migration；由 `ensureRagFtsSchema()` 幂等创建。生成下一笔迁移前 `drop-fts`，迁移后 `ensure-fts`；干净库要验 `MATCH` 能跑。

---

## 15. 与旧方案的差异清单（给评审用）

1. **不再按文章粗筛，也不再全量扫块**：去掉 `take: 8` 与 `LIKE`；关键词通道改成 FTS5 倒排候选 + `bm25()` 排序，候选回表后做 2-token 下界。
2. **中文不再整串匹配**：切词 = 词典词（Segmenter）+ 只对它切不出的连续单字段（未识别段）补二元组；**不把整段中文无差别展开成二元组**（跨词废词实测会把错误文档顶到第一）。
3. **新增相似度下限**（D9）与**同节上限**（D10）——你的方案里没有，但不加会让「无关问题也永远有 5 条」。
4. **向量维度建议 1024 而非 128**；128 维在当前规模省不下资源。
5. **本期不上 `sqlite-vec`**；JS 余弦就是你的 fallback，也是当前的主路径。
6. **索引触发在发布时异步执行**，草稿自动保存不触发。
7. **缓存按内容哈希跨文章共享**，且换模型后旧缓存不会被误用。
8. **默认返回 5 条**，片段 400 字符 / 总载荷 3000 字符不变。
9. **结果里补文章 id** —— 当时 `search_article_snippets` 不印标识，`read_other_article_section` 却要模型「原样使用检索结果里的标识」，这条链本来就是断的。
10. **文章页会话排除当前文章**，与工具声明里的「其它文章」对齐。

/** 一篇文章切成的一个检索块（尚未落库） */
export interface ChunkDraft {
  /** 块在整篇文章里的顺序，从 0 连续 */
  ordinal: number;
  /** 小节在扁平小节列表里的下标；空小节占号但不产块 */
  sectionIndex: number;
  /** 叶子小节名；文首为 `文首` */
  heading: string;
  /** 面包屑（如 `二、模型输出 > 2.2 JSON 碎片`），只进向量与词频 */
  headingPath: string;
  /** 块正文，不含标题行 */
  text: string;
}

/** 从库里读出的检索块 */
export interface IndexedChunk {
  id: string;
  articleId: string;
  articleTitle: string;
  articleUpdatedAt: Date;
  ordinal: number;
  sectionIndex: number;
  heading: string;
  text: string;
  termFrequency: Record<string, number>;
  tokenCount: number;
  /** null = 尚未向量化，关键词通道照常可用 */
  embeddingHash: string | null;
}

/** 单条通道的打分结果 */
export interface ScoredChunk {
  chunk: IndexedChunk;
  score: number;
}

/** 最终返回给工具的一条命中 */
export interface RetrievedHit {
  chunk: IndexedChunk;
  snippet: string;
}

/** 查询侧降级原因：只换脚注，不报错 */
export type DegradedReason = 'vector_disabled' | 'vector_unavailable';

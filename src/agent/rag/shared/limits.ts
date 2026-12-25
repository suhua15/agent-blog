/** 检索结果条数与载荷上界；工具层的 `SEARCH_ARTICLE_SNIPPETS_LIMITS` 从这里派生 */
export const RAG_RESULT_LIMITS = {
  /** 一次最多返回几条 */
  maxResultItems: 5,
  /** 单条片段上限 */
  snippetMaxChars: 400,
  /** content 总预算；脚注不计入 */
  resultMaxChars: 3000,
} as const;

/** 查询侧最多保留几个 token，防止模型传整段话 */
export const RAG_QUERY_TOKEN_LIMIT = 16;

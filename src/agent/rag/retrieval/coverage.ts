/**
 * 覆盖下界：1 个查询 token 只要求 1 个；2 个及以上要求 2 个。
 * 0 个 token 返回 0，调用方应在此之前结束查询。
 */
export function requiredMatchedTokenCount(queryTokenCount: number): number {
  if (queryTokenCount <= 0) return 0;
  return Math.min(2, queryTokenCount);
}

/**
 * 数查询 token 中有多少个出现在该块的词频里。
 * `queryTokens` 必须已去重；不同 token 只算一次。
 */
export function countMatchedTokens(
  termFrequency: Readonly<Record<string, number>>,
  queryTokens: readonly string[],
): number {
  let matchedTokenCount = 0;
  for (const token of queryTokens) {
    if (Object.hasOwn(termFrequency, token) && termFrequency[token] > 0) {
      matchedTokenCount += 1;
    }
  }
  return matchedTokenCount;
}

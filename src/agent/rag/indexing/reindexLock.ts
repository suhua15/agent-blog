const pendingByArticle = new Map<string, Promise<unknown>>();

/** 同一文章的进程内串行；PM2 单实例足够，扩容时要换 DB 锁 */
export async function withArticleLock<T>(articleId: string, operation: () => Promise<T>): Promise<T> {
  const previous = pendingByArticle.get(articleId) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  pendingByArticle.set(articleId, current); // 更新锁的id

  try {
    return await current;
  } finally {
    // 检查是否是当前锁，是的话才删
    if (pendingByArticle.get(articleId) === current) {
      pendingByArticle.delete(articleId);
    }
  }
}

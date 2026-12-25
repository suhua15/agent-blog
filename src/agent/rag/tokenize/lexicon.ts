/**
 * 最小停用词集。`中/上/下/从/对/为/以/会/能/要/让/给/到` 不在这里：
 * 它们是 `主从`、`上游`、`下游`、`会话`、`能力` 这类领域词的一部分。
 */
export const STOPWORDS: Readonly<Record<string, true>> = {
  的: true, 了: true, 是: true, 在: true, 和: true, 与: true,
  就: true, 也: true, 都: true, 而: true, 及: true, 或: true,
  这: true, 那: true, 有: true, 不: true, 我: true, 你: true,
  他: true, 它: true, 我们: true, 你们: true, 他们: true,
  一个: true, 这个: true, 那个: true, 怎么: true, 什么: true,
  为什么: true, 如何: true, 可以: true, 没有: true, 就是: true,
  不是: true, 还是: true, 也是: true,
  the: true, a: true, an: true, of: true, to: true, and: true,
  or: true, is: true, are: true, was: true, were: true, in: true,
  on: true, for: true, with: true, this: true, that: true, it: true,
};

/** 只收 Segmenter 会拆成「2+1」、且后接单字时会产生跨词废词的领域词 */
export const DOMAIN_TERMS: Readonly<Record<string, true>> = {
  数据库: true,
  服务器: true,
  编辑器: true,
  浏览器: true,
  编译器: true,
  中间件: true,
};

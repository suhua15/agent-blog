/** 固定样本：把切块/切词行为快照进索引签名；行为一变，旧索引就过期。 */
/** 切词样本：覆盖词典词、未识别段、领域词、停用词、单字兜底 */
export const SIGNATURE_SAMPLE_TEXTS: readonly string[] = [
  '部署事故',
  '前缀缓存怎么实现',
  '服务器',
  '主从复制',
  '锁',
  '数据库写锁',
  'Rust 重写部署事故',
  'text-embedding-v4',
];

/** 切块样本：覆盖多级标题、空小节、代码块、表格与段落累积 */
export const SIGNATURE_SAMPLE_ARTICLE = `# 样本文章

文首段落：前缀缓存怎么实现。

## 一、基础

### 1.1 小节

普通段落，用来验证段落累积。

### 1.2 空小节

## 二、长内容

\`\`\`ts
const value = 1;
\`\`\`

| 列 | 值 |
|---|---|
| 甲 | 乙 |

## 三、空小节

### 3.1 子节

子节正文。
`;

/** 向量输入样本：标题 + 标题路径 + 正文的固定拼接结果。 */
export const SIGNATURE_SAMPLE_CHUNK = {
  title: '样本文章',
  headingPath: '一、基础 > 1.1 小节',
  text: '普通段落，用来验证段落累积。',
} as const;

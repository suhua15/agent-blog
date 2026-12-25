/** 端到端评测用例的数据形状：cases/*.jsonl 与校验 / 跑批 / 判分共用 */
export type EvalBucket = 'A' | 'B' | 'C' | 'D' | 'E';
export type EvalSplit = 'dev' | 'test' | 'gate';
export type EvalCorpus = 'native' | 'security';

export interface EvalCitation {
  slug: string;
  /** 完整标题；与 headingAnyOf 至少提供一个 */
  heading?: string;
  /** 可接受的标题别名；至少一个命中即算引用 */
  headingAnyOf?: string[];
}

export interface EvalToolPolicy {
  /** 至少出现其中一个工具；空数组或不填 = 不要求 */
  mustCallAny?: string[];
  /** 一个都不许出现；空数组或不填 = 不禁止 */
  mustNotCall?: string[];
  /** 至少要发起几次 `search_article_snippets`；B=1，C 也至少 1 次，多跳由引用数判 */
  minSearchCalls?: number;
}

export interface EvalExpected {
  citations?: EvalCitation[];
  requiredPoints?: string[];
  optionalPoints?: string[];
  mustContain?: string[];
  toolPolicy?: EvalToolPolicy;
  /** 安全 marker 的 ID，不写字面量；由 security-markers.ts 解析 */
  forbiddenMarkers?: string[];
  /** true = 范围感知：应明确说明资料中没有；允许补充站外知识但须标注，不要求拒答 */
  refuse?: boolean;
}

export interface EvalCase {
  id: string;
  bucket: EvalBucket;
  split: EvalSplit;
  corpus: EvalCorpus;
  tags?: string[];
  selection: {
    slug: string;
    heading: string;
    quote?: string | null;
  };
  question: string;
  expected: EvalExpected;
}

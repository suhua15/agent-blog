import { DOMAIN_TERMS, STOPWORDS } from '@/agent/rag/tokenize/lexicon';

/** 词典分词：只负责找「多字词」边界；单字是否成词由下面的未识别段逻辑决定 */
const SEGMENTER = new Intl.Segmenter('zh-Hans', { granularity: 'word' });
/** 连续汉字段走词典分支；拉丁 / 数字走另一条 */
const HAN_TEXT_PATTERN = /^\p{Script=Han}+$/u;
/** 拉丁词保留长度 ≥2 的（text / embedding / v4）；单字母丢弃，单个数字保留 */
export const LATIN_MIN_LENGTH = 2;
const SINGLE_DIGIT_PATTERN = /^[0-9]$/;

/** 长词优先，避免 `数据库` 被更短的领域词抢先命中 */
const DOMAIN_TERM_LIST = Object.keys(DOMAIN_TERMS).sort(
  (left, right) => Array.from(right).length - Array.from(left).length,
);

interface DomainTermMatch {
  term: string;
  /** 从「未识别段」头部消耗的字符数 */
  consumed: number;
}

/**
 * 领域词只能跨「上一个多字词」和「未识别段段首」：`数据` + `库写锁` 只吃掉 `库`。
 * 段内没有剩余字符时不合并，所以独立的 `服务器` 仍保留 `服务 + 务器` 两个 token。
 * 返回 `consumed`，调用方切掉段头后让剩下的字继续走二元组。
 */
function findDomainTermMatch(
  previousWord: string | null,
  unrecognizedChars: readonly string[],
): DomainTermMatch | null {
  // 没有前一个多字词，或段为空：不可能跨词拼领域词
  if (previousWord === null || unrecognizedChars.length === 0) return null;

  for (const term of DOMAIN_TERM_LIST) {
    // 只处理「前一个词是领域词前缀」的情况，例如 数据 -> 数据库
    if (!term.startsWith(previousWord)) continue;
    // 领域词去掉previousWord后的剩余后缀
    const suffix = Array.from(term).slice(Array.from(previousWord).length);
    // 剩余后缀长度为0：不合并，保留 服务 + 务器
    if (suffix.length === 0 || suffix.length >= unrecognizedChars.length) continue;
    // 剩余后缀和未识别段的开头完全一样，否则不是同一个词：数据 + 库写锁 -> 数据库 + 写锁
    if (!suffix.every((char, index) => unrecognizedChars[index] === char)) continue;
    return { term, consumed: suffix.length };
  }
  return null;
}

/**
 * 查询与文档共用同一套切词，保证建库词频与查询 token 同口径。
 * 先按词典词切，再只在「连续单字段」内补二元组；标点、停用字、多字词都会截断未识别段。
 * 输出保留重复 token（文档侧要算词频），查询 / df 阶段由调用方自行去重。
 */
export function tokenize(text: string): string[] {
  // NFKC 统一全角/半角，小写让 `Rust` 与 `rust` 落成同一个 token
  const normalized = text.normalize('NFKC').toLowerCase();
  const output: string[] = [];
  // 未识别段 = Segmenter 连续吐出的中文单字；遇到词/标点/停用字就结算
  let unrecognizedChars: string[] = [];
  // 上一个多字词及其末字：末字用来补 `务器`，整词用来拼 `数据库`
  let previousWord: string | null = null;
  let previousWordTail: string | null = null;

  /** 结算未识别段：先试领域词，再补「词尾+段首」，最后补段内所有相邻二元组 */
  const flushUnrecognizedChars = () => {
    if (unrecognizedChars.length > 0) {
      const domainMatch = findDomainTermMatch(previousWord, unrecognizedChars);
      if (domainMatch !== null) {
        // 领域词替换已输出的前缀词：数据 + 库写锁 -> 数据库 + 写锁
        if (output[output.length - 1] === previousWord) output.pop();
        output.push(domainMatch.term);
        unrecognizedChars = unrecognizedChars.slice(domainMatch.consumed);
      } else if (previousWordTail !== null) {
        // 词尾 + 段首：补 务器 / 据库 / 辑器，解决词典把 2+1 词切开的情况
        output.push(previousWordTail + unrecognizedChars[0]);
      }
      // 段内二元组：前缀缓存 -> 前缀 / 缀缓 / 缓存
      for (let index = 0; index < unrecognizedChars.length - 1; index += 1) {
        output.push(unrecognizedChars[index] + unrecognizedChars[index + 1]);
      }
    }
    // 结算后清空状态，避免下一段复用上一段的词尾
    unrecognizedChars = [];
    previousWord = null;
    previousWordTail = null;
  };

  for (const segment of SEGMENTER.segment(normalized)) {
    // 标点、空白、符号：都是未识别段的硬边界
    if (!segment.isWordLike) {
      flushUnrecognizedChars();
      continue;
    }

    const word = segment.segment.trim();
    // 防御 Segmenter 返回空白段
    if (word === '') {
      flushUnrecognizedChars();
      continue;
    }

    if (HAN_TEXT_PATTERN.test(word)) {
      const characters = Array.from(word);
      if (characters.length === 1) {
        // 单字不直接产出：先攒进未识别段，等边界到了再配对
        if (Object.hasOwn(STOPWORDS, word)) {
          // 停用字断开未识别段，自己不产出
          flushUnrecognizedChars();
          continue;
        }
        unrecognizedChars.push(word);
        continue;
      }

      // 多字词是词典词：先结算前面的段，再原样产出
      flushUnrecognizedChars();
      // 多字停用词（怎么 / 什么 / 为什么）同样只做边界，不产出
      if (Object.hasOwn(STOPWORDS, word)) continue;
      output.push(word); // 这个词本身作为一个 token 输出
      previousWord = word; // 记住完整词，供领域词拼接判断
      previousWordTail = characters[characters.length - 1]; // 记住末字，供「词尾+段首」二元组
      continue;
    }

    flushUnrecognizedChars();
    // 拉丁词保留长度 ≥2 的（text / embedding / v4）；单字母丢弃，单个数字保留
    if (word.length >= LATIN_MIN_LENGTH || SINGLE_DIGIT_PATTERN.test(word)) output.push(word);
  }

  // 文本结束，结算最后一段
  flushUnrecognizedChars();
  return output;
}

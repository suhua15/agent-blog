/**
 * 注释纪律两档：JSDoc 声明块（`/**` 开头）内容行 ≤ 3，`//` 与普通块注释 ≤ 1 —— 棘轮制，只卡新增。
 * 存量登记在 `scripts/comment-lines-baseline.json`（文件 → 允许的超限块数），压掉一处就把它调小。
 * 计数口径：注释壳、块内空行、`@param` 一类参数说明、`===` 横幅都不算。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASELINE_URL = new URL("../comment-lines-baseline.json", import.meta.url);
/** 仓库根：基线文件在 `scripts/` 下，取其父目录（不依赖 cwd，也不假设仓库路径里有 `/code/`） */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(BASELINE_URL)), "..");

/** 转成基线键用的仓库相对路径（统一正斜杠）；仓库外的文件原样返回，查不到基线就按 0 算 */
function toBaselineKey(filename) {
  if (!path.isAbsolute(filename)) return filename;
  const relative = path.relative(REPO_ROOT, filename);
  if (relative.startsWith("..")) return filename;
  return relative.split(path.sep).join("/");
}

/** 读棘轮基线（按规则文件定位，与 cwd 无关）。读不到就 fail closed：报一条，不刷屏 */
function loadBaseline() {
  try {
    const parsed = JSON.parse(fs.readFileSync(BASELINE_URL, "utf8"));
    return { files: parsed.files ?? {}, loaded: true };
  } catch (error) {
    return { files: {}, loaded: false, error };
  }
}

const PARAM_TAG = /^@\w+/;
const FENCE = /^=+\s*$/;

/** 只去掉注释壳：行首的 `*`（JSDoc 每行都有）与两侧空白 */
function stripShell(line) {
  return line.replace(/^\s*\*?\s?/, "").trim();
}

function countContentLines(lines) {
  let count = 0;
  for (const line of lines) {
    const text = stripShell(line);
    if (!text) continue; // 块内空行
    if (PARAM_TAG.test(text)) continue; // 参数说明
    if (FENCE.test(text)) continue; // 横幅分隔线
    count += 1;
  }
  return count;
}

/** `===` 打头的横幅（整块跳过）：本仓用它标「这下面是文档级说明」 */
function isBanner(lines) {
  return FENCE.test(stripShell(lines[0] ?? ""));
}

/** 块的档位：`/**` 开头的块注释是声明块（上限 3 行），其余（`//` 连行、普通块注释、JSX 注释）是行内块（上限 1 行） */
function isDocblock(block) {
  return !block.isLine && (block.lines[0] ?? "").startsWith("*");
}

const rule = {
  meta: {
    type: "suggestion",
    docs: { description: "声明块注释 ≤ 3 行、行内块注释 ≤ 1 行（见 AGENTS.md §注释）" },
    schema: [
      {
        type: "object",
        properties: { docblockMax: { type: "number" }, inlineMax: { type: "number" } },
        additionalProperties: false,
      },
    ],
    messages: {
      tooLongNew:
        "{{tier}}超限 {{count}} 行（上限 {{max}}）：本文件的超限块已超过棘轮基线 {{allowed}} —— 压到限内，或把细节搬 `docs/`（只留指针），或——这个方法该拆？",
      noBaseline: "读不到 `scripts/comment-lines-baseline.json`：注释纪律棘轮失效，请先补回该文件",
    },
  },

  create(context) {
    const docblockMax = context.options[0]?.docblockMax ?? 3;
    const inlineMax = context.options[0]?.inlineMax ?? 1;
    const baseline = loadBaseline();
    const filename = context.filename ?? context.getFilename();
    const relative = toBaselineKey(filename);

    return {
      Program() {
        const sourceCode = context.sourceCode ?? context.getSourceCode();

        // 相邻的 `//` 行并成一块（单块注释的判据是「连续」，与纪律一致）
        const blocks = [];
        for (const comment of sourceCode.getAllComments()) {
          const isLine = comment.type === "Line";
          const previous = blocks[blocks.length - 1];
          if (isLine && previous?.isLine && previous.endLine + 1 === comment.loc.start.line) {
            previous.lines.push(comment.value);
            previous.endLine = comment.loc.end.line;
            previous.node = comment;
            continue;
          }
          blocks.push({
            isLine,
            lines: [comment.value],
            endLine: comment.loc.end.line,
            node: comment,
          });
        }

        if (!baseline.loaded) {
          context.report({ loc: { start: { line: 1, column: 0 } }, messageId: "noBaseline" });
          return;
        }

        const offenders = [];
        for (const block of blocks) {
          const lines = block.lines.join("\n").split("\n");
          if (isBanner(lines)) continue;
          const docblock = isDocblock(block);
          const max = docblock ? docblockMax : inlineMax;
          const count = countContentLines(lines);
          if (count > max) {
            offenders.push({ loc: block.node.loc, count, max, tier: docblock ? "声明块注释" : "行内块注释" });
          }
        }
        if (offenders.length === 0) return;

        // 棘轮：**只报超出基线的那些**（基线内的算存量，登记在基线文件里，由 `04` 欠账 31 追踪清理）。
        // 规则不能改单条报告的严重级别（级别由配置决定）⇒ 想「存量只 warn」就得拆成两条规则；
        // 代价是 lint 输出被大量 warning 淹掉，所以这里选「只报新增、配 error」。
        const allowed = baseline.files[relative] ?? 0;
        for (const offender of offenders.slice(allowed)) {
          context.report({
            loc: offender.loc,
            messageId: "tooLongNew",
            data: { count: offender.count, max: offender.max, tier: offender.tier, allowed, file: relative },
          });
        }
      },
    };
  },
};

export default rule;

// 校验「客户端可达的 ask 读端点不把装配序列 / 原始事件行送回客户端」
//
// 【为什么需要它】`system/message` 明文入库（`10-…` §4.7 的决策）之后，提示词就在库里。
// 今天它读不出去**靠的是结构性事实**：`GET /api/ask/sessions/[id]` 只回投影三件（turns / notices / steps），
// 管理员那条才回 `messages`，而 `/events` 原始行端点早删了。结构性事实会被顺手改掉 —— 一条注释拦不住，
// 所以判据落成能变红的门禁。（AGENTS.md：门禁只有能变红才算数。）
//
// ⚠️ 它是**金丝雀**不是证明：只查明显形态（属性 / 成员访问 / 已知助手函数），
//    拦不住 `{ ...projection }` 这类展开。真正的保证仍是那条结构性事实。
//
// 规则：`src/app/api/ask/**` 下任何文件不得出现
// 1. `messages:`（响应体里塞装配序列）或 `.messages`（成员访问）；
// 2. `buildSessionMessageRows`（管理员的「消息行」助手，只有后台允许用）；
// 3. `surfaceOp` / `sourceEventSeqs`（原始事件行的列 —— 出现即说明在读原始行）。
// 确需例外：在该行写 `check-ask-read-surface-allow` 注释（本文件只认这个标记，不维护名单）。
//
// 变红自检：`printf 'const x = { messages: [] };\n' >> src/app/api/ask/quota/route.ts` 后跑一遍应当报错。
//
// 用法：node scripts/check-ask-read-surface.mjs

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SCAN_ROOT = path.join(ROOT, 'src/app/api/ask');
const ALLOW_MARKER = 'check-ask-read-surface-allow';

/** 禁止出现的形态（每条的 message 说清「为什么它意味着泄了一条通道」） */
const FORBIDDEN = [
  { pattern: /\bmessages\s*:/, reason: '响应体里出现了 `messages`（装配序列只喂模型，不上线）' },
  { pattern: /\.messages\b/, reason: '读取了投影的 `messages`（它只在服务端装配内部流动）' },
  { pattern: /\bbuildSessionMessageRows\b/, reason: '`buildSessionMessageRows` 只许管理员端点用' },
  { pattern: /\bsurfaceOp\b/, reason: '`surfaceOp` 是原始事件行的列 —— 出现即说明在读原始行' },
  { pattern: /\bsourceEventSeqs\b/, reason: '`sourceEventSeqs` 是原始事件行的列 —— 出现即说明在读原始行' },
];

function walk(directory, collected = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(absolute, collected);
    else if (/\.(ts|tsx)$/.test(entry.name)) collected.push(absolute);
  }
  return collected;
}

if (!fs.existsSync(SCAN_ROOT)) {
  console.error(`❌ 找不到扫描根目录：${path.relative(ROOT, SCAN_ROOT)}（目录搬走了？门禁会静默失效）`);
  process.exit(1);
}

const failures = [];
for (const file of walk(SCAN_ROOT)) {
  const relative = path.relative(ROOT, file);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((text, index) => {
    if (text.includes(ALLOW_MARKER)) return;
    for (const rule of FORBIDDEN) {
      if (rule.pattern.test(text)) {
        failures.push(`${relative}:${index + 1} ${rule.reason}`);
      }
    }
  });
}

if (failures.length > 0) {
  console.error('❌ ask 读端点边界检查失败（提示词/装配序列可能回传客户端）：');
  for (const failure of failures) console.error(`   ${failure}`);
  console.error(`\n确需例外：在该行写 ${ALLOW_MARKER} 注释。`);
  process.exit(1);
}

console.log(`✅ ask 读端点边界检查通过：${walk(SCAN_ROOT).length} 个文件里没有装配序列 / 原始事件行上线。`);

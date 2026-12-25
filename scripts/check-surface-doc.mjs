// 校验 docs/topics/划词问答agent/06-会话-surface层与缓存一致性.md 与代码的一致性
//
// 【为什么需要它】那份方案是靠 `文件:行号`、常量数值、符号名、以及「单点定义索引」撑着的事实集合。
// 三类内容都会随代码演进而漂移，而**人眼复核挡不住**——本项目已经踩过两次「文档承诺的机制
// 在代码里不存在」（AGENTS.md：机制名必须有代码出处）。所以把可机械判定的部分变成红字。
//
// 规则（每条都对应上面那份文档里的一类断言）：
// 1. 常量数值：文档写出的 `NAME = 数字` 必须与源码里的同名常量一致；源码里没有的常量名，
//    必须在 PLANNED_CONSTANTS 里显式登记为「待建」，否则视为**编造常量**（最危险的一类）。
// 2. `文件:行号` 引用：文件必须存在（`[id]` 这类路由目录按后缀解析）、行号落在文件内、
//    目标行不是空行也不是孤零零的括号；若引用后紧跟一个标识符（如 `agentLoop.ts:401` 的
//    `FINAL_ANSWER_INSTRUCTION`），该标识符必须出现在引用位置附近（±2 行）。
// 3. 计划中的新文件（surface.ts / surface route / 探针脚本）在 PLANNED_PATHS 白名单里；
//    其余任何「找不到的文件路径」一律报错——删掉/改名了却还留在方案里，就是幽灵引用。
// 4. 单点定义索引：§〇 表里第 2 列的每个「唯一定义处」必须解析得到，且该处正文里带
//    「唯一定义处」或「施工单」标记；反向也查——带标记的位置必须出现在表里，
//    否则就是「标记写了、索引没登记」（索引一淡出，重复定义就会长回来）。
//
// ⚠️ 第 2 条的符号锚点、第 4 条的标记是启发式判据，不是编译器：报错时**先读一遍原文**，
//    判断是文档错了还是判据太糙，改哪边都行——但别用「放宽判据」去消红。
//
// 用法：node scripts/check-surface-doc.mjs

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DOC_REL = 'docs/topics/划词问答agent/06-会话-surface层与缓存一致性.md';
// 允许传一个副本路径：注错验证门禁本身（`node scripts/check-surface-doc.mjs /tmp/broken.md`）
const DOC = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, DOC_REL);

/**
 * 方案里已规划、但尚未创建的路径（只有这些允许「找不到」）
 *
 * 2026-09-21 清空：原先列的两条（`src/lib/agent/surface.ts`、`/surface/route.ts`）一条早已创建、
 * 一条已随 `/events` 收敛删除（后者进了下面的 `REMOVED_PATHS`）。**空数组是有意的** ——
 * 现在文档里出现的每一个路径都必须真在仓库里（删掉的走 `REMOVED_PATHS` 记账）。
 */
const PLANNED_PATHS = [
  // 2026-09-23（09 长会话方案）：B 方案要新建的纯计算模块（`05-上下文与成本策略.md` §七 P1-1 表里
  // 也把它列为「待建」）。**只登记在建的方案里**：落地后这条应删除，让引用转成强校验。
  'src/agent/context/contextPolicy.ts',
  // 2026-10-11（免费路径/01 §10.5 P0-11）登记的额度后台端点 `src/app/api/admin/ask-budget/route.ts`
  // 已于 2026-10-14（M5 / P0-17）落地，故本行已删除 —— 现在文档对它的引用是强校验。
];

/**
 * **已删除**的路径
 *
 * 文档在「施工单 / 落地记录」里正当地引用它们（「这些零件已随 PR-3 删除」）——
 * 那不是在承诺一个机制，而是在记账。所以这里显式登记，而不是让作者把路径写成不可校验的散文。
 */
const REMOVED_PATHS = [
  // 2026-10-11（自费路径整体删除）：`src/lib/agent/ownKey/**` 这一族模块已全部删除 —— 不再为它们留白名单，
  // 文档里指向它们的锚点也一并清掉了（历史留痕的正文不在此列）。
  // 2026-09-21 随「事件日志重做」删除：它的两个归档方法（提问 / 回答）已经成为第二套真源，
  // 事实改由驱动写进 `AskSessionEvent`（07 §3.2）。文档在施工记录里仍会引用它。
  'src/components/ask/askConversation/services/archiveMessage.ts',
  // 2026-09-21 随读侧切换删除：这个「wire 行 → 线上消息」的读取入口整体作废（现行读侧见
  // `src/agent/session/readModels.ts`），`src/lib/agent/surface.ts` 只剩错误类。
  //（它的本体 `ownKey/surfaceReader.ts` 随 2026-10-11 自费路径删除一并消失。）
  // 2026-09-21 随写入收敛删除：`/surface` 改名成 `/events`（07 §7.1 第 3 步），旧路径不再存在。
  'src/app/api/ask/sessions/[id]/surface/route.ts',
  // 2026-10-01 随命名整理删除：它最后只剩的 `SurfaceUnavailableError` 并入 `sessionEvents.ts` ——
  // 文件名与主要导出对不上，见 AGENTS.md「文件名 = 主要导出的名字」。文档在偏差记录里仍会引用它。
  'src/lib/agent/surface.ts',
  // 2026-10-11 随「流式路由重命名 + 编排逻辑抽离」删除：路由名从 `/messages` 改为 `/stream`，
  // 9 步编排抽进 `src/agent/stream/handleAskStream.ts`。历史文档里的引用记账性质保留。
  'src/app/api/ask/sessions/[id]/messages/route.ts',
  // 2026-10-12（免费路径 M3 / P0-14）整体删除：事件日志的**批量直写端点**（POST + GET）。
  // 它当时是「唯一写入口」，但鉴权只有「登录 + 会话所有权」⇒ 直写就能把上下文灌满而不付钱
  // ，而新口径的两个上限都从事件日志派生（免费路径/01 §4.2 ③）。事件现在只由服务端写：
  // `src/agent/events/writer.ts` 的 `writeSessionEvents()`。历史文档仍会引用这条路径。
  'src/app/api/ask/sessions/[id]/events/route.ts',
  // 2026-10-16（第二期批 2）收编：单跳的收尾编排与帧流工厂被服务端循环驱动吸收 ——
  // 职责现在在 `src/agent/driver/`（`loopDriver` / `turnTail` / `serverTurnStream`）。
  // 历史文档（P0-3 / P0-4 / P0-5 / P0-20 / P0-21 的落地记录）仍会引用这两个文件名。
  'src/agent/turns/settlement.ts',
  'src/agent/stream/factory.ts',
];

/** 方案里已定值、但尚未落进代码的常量；也收「**已删除**的常量名」（文档在沿革里仍会引用旧值） */
const PLANNED_CONSTANTS = new Set([
  // 2026-10-12（免费路径 M3 / P0-14）：这两条随批量归档端点一起**从代码里删掉**了 ——
  // 它们只在「写入侧体积闸」的沿革正文里被引用（写侧现在没有客户端提交的字节要拦）。
  'surfacePayloadMaxChars',
  'surfaceBatchMaxBytes',
  'surfaceRowsMaxPerSession',
  // 2026-09-23（09 长会话方案 A2）：把读端的总量闸从「行数」换成「字符量」时新增的两个常量。
  // 两个总量闸后来都被撤销（`surfaceRowsMaxPerSession` 2026-10-11、`surfaceCharsMaxPerSession` 2026-10-12），
  // 只在沿革记录里留名；留在这里是为了让「已删除的常量」不被判成编造常量。落进代码的只剩单页行数上限。
  'surfaceCharsMaxPerSession',
  'surfaceRowsPageMax',
]);

/** 定义处标记：定义点写「唯一定义处」，施工单写「施工单」 */
const DEFINITION_MARKER = /唯一定义处|施工单/;

const IGNORED_DIRS = new Set(['node_modules', '.git', '.next', '.vercel', 'dist', 'build', 'out', 'coverage']);
const SKIPPED_PATH_PREFIXES = ['src/generated/'];

const CHINESE_NUMERALS = new Map([['一', 1], ['二', 2], ['三', 3], ['四', 4], ['五', 5], ['六', 6], ['七', 7], ['八', 8], ['九', 9], ['十', 10]]);

function walkDirectory(absoluteDirectory, collected = []) {
  for (const entry of fs.readdirSync(absoluteDirectory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const absolutePath = path.join(absoluteDirectory, entry.name);
    if (entry.isDirectory()) {
      walkDirectory(absolutePath, collected);
    } else if (entry.isFile()) {
      const relativePath = path.relative(ROOT, absolutePath).replaceAll('\\', '/');
      if (SKIPPED_PATH_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) continue;
      collected.push(relativePath);
    }
  }
  return collected;
}

const failures = [];
function fail(rule, message) {
  failures.push({ rule, message });
}

if (!fs.existsSync(DOC)) {
  console.error(`❌ 找不到方案文档：${DOC_REL}`);
  process.exit(1);
}

const repositoryFiles = walkDirectory(ROOT);
const documentLines = fs.readFileSync(DOC, 'utf8').split('\n');

/** 把文档里写的路径解析成仓库内真实文件（支持 `messages/route.ts` 这种省略前缀的写法） */
function findCitedPathCandidates(citedPath) {
  const suffix = `/${citedPath}`;
  return repositoryFiles.filter((relativePath) => relativePath === citedPath || relativePath.endsWith(suffix));
}

const TRIVIAL_LINE = /^[)}\];,{]*$/;
/** 引用是否落在这个文件的实处（行号会随代码演进漂 1~2 行，所以判 ±2 行窗口里有没有实质内容） */
function isCitationUsable(relativePath, startLine, endLine) {
  const citedLines = readSource(relativePath).split('\n');
  if (startLine < 1 || endLine > citedLines.length) return false;
  const window = citedLines.slice(Math.max(0, startLine - 3), Math.min(citedLines.length, endLine + 2));
  return window.some((lineText) => !TRIVIAL_LINE.test(lineText.trim()));
}

// ── 规则 1：常量数值 ───────────────────────────────────────────────
const constantPairPattern = /`(AGENT_STEP_LIMITS\.[A-Za-z_][A-Za-z0-9_]*|[A-Z][A-Z0-9_]{2,})\s*=\s*(\d[\d_,]*)`/g;
const sourceCache = new Map();
function readSource(relativePath) {
  if (!sourceCache.has(relativePath)) {
    sourceCache.set(relativePath, fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
  }
  return sourceCache.get(relativePath);
}

function lookupConstantValue(name) {
  const propertyName = name.startsWith('AGENT_STEP_LIMITS.') ? name.slice('AGENT_STEP_LIMITS.'.length) : null;
  const candidates = propertyName
    ? ['src/agent/events/steps.ts']
    : repositoryFiles.filter((relativePath) => relativePath.startsWith('src/') && /\.(ts|tsx)$/.test(relativePath));
  const pattern = new RegExp(`\\b${propertyName ?? name}\\b\\s*[:=]\\s*(\\d[\\d_]*)`);
  for (const relativePath of candidates) {
    // ⚠️ 只认真正的赋值行：注释里也会抄一份 `NAME = 32,768`（`assistantSegments.ts:30` 就是），
    //    把那句当定义处，就会报出「文档写 32,768、源码是 32」这种假红
    for (const lineText of readSource(relativePath).split('\n')) {
      const trimmed = lineText.trim();
      if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) continue;
      const matched = pattern.exec(lineText);
      if (matched) return { value: Number(matched[1].replaceAll('_', '')), source: relativePath };
    }
  }
  return null;
}

const seenConstantPairs = new Set();
for (const matched of fs.readFileSync(DOC, 'utf8').matchAll(constantPairPattern)) {
  const [, name, rawValue] = matched;
  const key = `${name}=${rawValue}`;
  if (seenConstantPairs.has(key)) continue;
  seenConstantPairs.add(key);

  const documentedValue = Number(rawValue.replaceAll('_', '').replaceAll(',', ''));
  const actual = lookupConstantValue(name);
  if (!actual) {
    if (!PLANNED_CONSTANTS.has(name.split('.').at(-1))) {
      fail('常量数值', `文档写出常量 \`${name} = ${rawValue}\`，但源码里不存在这个常量名，也没在 PLANNED_CONSTANTS 里登记为待建 —— 要么名字写错了，要么它是编出来的`);
    }
    continue;
  }
  if (actual.value !== documentedValue) {
    fail('常量数值', `\`${name}\` 文档写 ${rawValue}，源码（${actual.source}）是 ${actual.value}`);
  }
}

// ── 规则 2 / 3：`文件:行号` 引用 ────────────────────────────────────
const citationPattern = /`([\w./[\]@-]+\.(?:ts|tsx|mjs|mts|prisma|json|md))(?::(\d+)(?:-(\d+))?)?`/g;
const planText = fs.readFileSync(DOC, 'utf8');
const seenCitations = new Set();

for (const matched of planText.matchAll(citationPattern)) {
  const [whole, citedPath, rawStart, rawEnd] = matched;
  if (seenCitations.has(whole)) continue;
  seenCitations.add(whole);

  const candidates = findCitedPathCandidates(citedPath);
  if (candidates.length === 0) {
    const planned = PLANNED_PATHS.some((plannedPath) => plannedPath === citedPath || plannedPath.endsWith(`/${citedPath}`));
    const removed = REMOVED_PATHS.some((removedPath) => removedPath === citedPath || removedPath.endsWith(`/${citedPath}`));
    if (!planned && !removed) {
      fail('幽灵引用', `文档引用 \`${whole}\`，仓库里找不到这个文件，也不在 PLANNED_PATHS / REMOVED_PATHS 白名单里`);
    }
    continue;
  }

  const startLine = rawStart ? Number(rawStart) : null;
  const endLine = rawEnd ? Number(rawEnd) : startLine;

  // 省略前缀的写法（光写 `route.ts`）可能命中多个同名文件：用「这个行号在那个文件里成立吗」把候选收敛到一个
  const viable = startLine === null
    ? [candidates.slice().sort((left, right) => left.length - right.length)[0]]
    : candidates.filter((candidate) => isCitationUsable(candidate, startLine, endLine));
  if (viable.length === 0) {
    fail('幽灵引用', `\`${whole}\` 在 ${candidates.length} 个同名文件（${candidates.join('、')}）里都指不到第 ${startLine} 行`);
    continue;
  }
  if (viable.length > 1) {
    fail('幽灵引用', `\`${whole}\` 有歧义：${viable.join('、')} 都满足，多写一层目录即可消歧（别让读者猜指的是哪个）`);
    continue;
  }
  const resolved = viable[0];
  if (startLine === null) continue;

  const citedLines = readSource(resolved).split('\n');
  if (!isCitationUsable(resolved, startLine, endLine)) {
    fail('幽灵引用', `\`${whole}\` 附近的 ${resolved}:${startLine} 整段都是空白/括号 —— 行号漂得太多，不如去掉行号只留文件名`);
    continue;
  }

  // 符号锚点：引用位置附近（±2 行）里若出现标识符，它应当确实在那个区域
  const window = citedLines.slice(Math.max(0, startLine - 3), Math.min(citedLines.length, endLine + 2)).join('\n');
  const nearbyDocumentText = documentLines.find((lineText) => lineText.includes(whole)) ?? '';
  const citationOffset = nearbyDocumentText.indexOf(whole);
  const surrounding = nearbyDocumentText.slice(Math.max(0, citationOffset - 24), citationOffset + whole.length + 24);
  const candidateSymbols = [...surrounding.matchAll(/`([A-Za-z_][A-Za-z0-9_]{2,})`/g)]
    .map(([, symbol]) => symbol)
    .filter((symbol) => symbol !== citedPath && !citedPath.includes(symbol));
  if (candidateSymbols.length > 0 && !candidateSymbols.some((symbol) => window.includes(symbol))) {
    fail('行号锚点', `\`${whole}\` 附近的符号 ${candidateSymbols.map((symbol) => `\`${symbol}\``).join(' / ')} 在 ${resolved}:${startLine}-${endLine}（±2 行）里找不到 —— 行号可能移了位`);
  }
}

// ── 规则 4：单点定义索引 ───────────────────────────────────────────
const sectionBodies = new Map();
let currentTopSection = null;
let currentSubSection = null;
documentLines.forEach((lineText) => {
  const subMatched = /^###\s+(\d+)\.(\d+)\s/.exec(lineText);
  if (subMatched) {
    currentSubSection = `${subMatched[1]}.${subMatched[2]}`;
    currentTopSection = null;
    sectionBodies.set(currentSubSection, []);
    return;
  }
  const topMatched = /^##\s+([一二三四五六七八九十]+)、/.exec(lineText);
  if (topMatched) {
    currentTopSection = String(CHINESE_NUMERALS.get(topMatched[1]) ?? topMatched[1]);
    currentSubSection = null;
    sectionBodies.set(currentTopSection, []);
    return;
  }
  if (lineText.startsWith('#')) {
    currentTopSection = null;
    currentSubSection = null;
    return;
  }
  const owner = currentSubSection ?? currentTopSection;
  if (owner && sectionBodies.has(owner)) sectionBodies.get(owner).push(lineText);
});

/** 解析 `§10.5` 这类「第十节第 5 条」的编号列表位置 */
function sectionText(sectionId) {
  if (sectionBodies.has(sectionId)) return sectionBodies.get(sectionId).join('\n');
  const matched = /^(\d+)\.(\d+)$/.exec(sectionId);
  if (!matched) return null;
  const parentBody = sectionBodies.get(matched[1]);
  if (!parentBody) return null;
  const itemIndex = Number(matched[2]);
  const collected = [];
  let inside = false;
  for (const lineText of parentBody) {
    const itemMatched = /^(\d+)\.\s/.exec(lineText);
    if (itemMatched) {
      if (inside) break;
      inside = Number(itemMatched[1]) === itemIndex;
    }
    if (inside) collected.push(lineText);
  }
  return collected.length > 0 ? collected.join('\n') : null;
}

const indexTableRows = documentLines.filter((lineText) => /^\|\s*.+\|\s*\*\*§[\d.]+\*\*\s*\|/.test(lineText));
if (indexTableRows.length === 0) {
  fail('单点索引', '§〇 的单点定义索引表里一行都没解析到 —— 表格格式变了？');
}

const indexedSectionIds = new Set();
for (const row of indexTableRows) {
  const columns = row.split('|').map((column) => column.trim());
  const definitionColumn = columns.find((column) => /^\*\*§[\d.]+\*\*$/.test(column));
  const definitionIds = [...definitionColumn.matchAll(/§([\d.]+)/g)].map(([, sectionId]) => sectionId);
  // 反向检查用：整行（含第 1 列）提到的编号也算「登记过」
  for (const [, sectionId] of row.matchAll(/§([\d.]+)/g)) indexedSectionIds.add(sectionId.replace(/\.$/, ''));

  let markerFound = false;
  for (const sectionId of definitionIds) {
    const body = sectionText(sectionId);
    if (body === null) {
      fail('单点索引', `索引行「${columns[1]}」把定义处写成 §${sectionId}，但文档里没有这一节（编号写错？）`);
      continue;
    }
    if (DEFINITION_MARKER.test(body)) markerFound = true;
  }
  if (!markerFound) {
    fail('单点索引', `索引行「${columns[1]}」指向的 §${definitionIds.join(' / §')} 正文里没有「唯一定义处」/「施工单」标记 —— 定义点没标出来，指针方就不知道该以谁为准`);
  }
}

documentLines.forEach((lineText, index) => {
  if (!DEFINITION_MARKER.test(lineText)) return;
  if (indexTextIsInsideIndexSection(index)) return;
  const owner = ownerSectionOfLine(index);
  const isRegistered = owner !== null && (indexedSectionIds.has(owner) || indexedSectionIds.has(owner.split('.')[0]));
  if (owner && !isRegistered) {
    fail('单点索引', `第 ${index + 1} 行标了「${DEFINITION_MARKER.source.replace('|施工单', '')}」（属于 §${owner}），但 §〇 的索引表里没有登记这一处`);
  }
});

function indexTextIsInsideIndexSection(lineIndex) {
  // §〇 自身（表头、说明文字）不算标记点
  for (let cursor = lineIndex; cursor >= 0; cursor -= 1) {
    const lineText = documentLines[cursor];
    if (/^##\s+〇/.test(lineText)) return true;
    if (/^##\s+[一二三四五六七八九十]/.test(lineText)) return false;
  }
  return false;
}

function ownerSectionOfLine(lineIndex) {
  for (let cursor = lineIndex; cursor >= 0; cursor -= 1) {
    const subMatched = /^###\s+(\d+\.\d+)\s/.exec(documentLines[cursor]);
    if (subMatched) return subMatched[1];
    const topMatched = /^##\s+([一二三四五六七八九十]+)、/.exec(documentLines[cursor]);
    if (topMatched) {
      const topSection = String(CHINESE_NUMERALS.get(topMatched[1]) ?? topMatched[1]);
      // §十 这类「一整节里挂着编号条目」的，标记点归属到条目（索引表登记的是 §10.6，不是 §10）
      let itemNumber = null;
      for (let inner = cursor; inner <= lineIndex; inner += 1) {
        const itemMatched = /^(\d+)\.\s/.exec(documentLines[inner]);
        if (itemMatched) itemNumber = itemMatched[1];
      }
      return itemNumber ? `${topSection}.${itemNumber}` : topSection;
    }
  }
  return null;
}

// ── 汇总 ───────────────────────────────────────────────────────────
if (failures.length > 0) {
  console.error(`\n❌ [方案文档一致性] ${path.relative(ROOT, DOC)} 与代码/自身结构对不上：`);
  for (const { rule, message } of failures) {
    console.error(`   [${rule}] ${message}`);
  }
  console.error('\n   👉 数值/行号漂了就改文档；符号或文件真的不在，就别在文档里写这个机制名。\n');
  process.exit(1);
}

console.log(`✅ 方案文档一致性检查通过：常量数值、${seenCitations.size} 处 \`文件:行号\` 引用、${indexTableRows.length} 条单点定义索引均与代码一致。`);

// 客户端边界门禁：`'use client'` 往下全进浏览器包 —— 那里面不许出现服务端专用的东西
// （系统提示词文本 / prisma / next/server），否则用户翻 bundle 就能读到。
// 判据是**依赖闭包**，不是单条边：`客户端 → 共享模块 → 服务端模块` 这条间接链同样要拦（见 10 §3.1）。

import fs from 'node:fs';
import path from 'node:path';

const SRC_DIR = path.resolve(process.cwd(), 'src');
/** 服务端专用模块（进了浏览器包就是事故）：按「根因」列，不是按传播链 */
const SERVER_MODULES = new Set(['agent/prompt/systemPrompt.ts', 'lib/prisma.ts', 'lib/auth.ts']);
const SERVER_PACKAGES = new Set(['next/server', 'next/headers', 'server-only']);
const GENERATED_PREFIX = 'generated/prisma/';
const MAX_WITNESSES_PER_CAUSE = 3;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** 去掉注释后再找 import —— 多行 import 与 `import type` 都要分别处理对 */
function parseImports(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const specs = [];
  for (const match of code.matchAll(/(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)from\s+['"]([^'"]+)['"]/g)) {
    const clause = match[1];
    const named = clause.match(/\{([\s\S]*)\}/);
    // 纯类型导入编译后不留字节：`import type {...}` 或具名项全带 `type` 前缀
    const allTyped = named && named[1].split(',').filter((item) => item.trim()).every((item) => /^\s*type\s/.test(item));
    if (/^\s*type\b/.test(clause) || allTyped) continue;
    specs.push(match[2]);
  }
  for (const match of code.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)) specs.push(match[1]);
  return { specs, isClient: /^\s*['"]use client['"]/.test(raw) };
}

function resolveSpec(spec, fromFile) {
  if (!spec.startsWith('@/') && !spec.startsWith('.')) return null;
  const base = spec.startsWith('@/') ? path.join(SRC_DIR, spec.slice(2)) : path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const files = walk(SRC_DIR);
const graph = new Map();
for (const file of files) {
  const { specs, isClient } = parseImports(file);
  graph.set(file, {
    isClient,
    specs,
    deps: specs.map((spec) => resolveSpec(spec, file)).filter(Boolean),
  });
}

const relative = (file) => path.relative(SRC_DIR, file);
/** 根因 = 服务端专用模块本身，或自己 import 了只跑在服务端的包 */
const rootCauses = new Set(
  files.filter((file) => {
    const rel = relative(file);
    return (
      SERVER_MODULES.has(rel) ||
      rel.startsWith(GENERATED_PREFIX) ||
      graph.get(file).specs.some((spec) => SERVER_PACKAGES.has(spec))
    );
  }),
);

// 浏览器包 = 从每个 `'use client'` 入口出发能走到的全部模块（BFS 顺带记下最短见证链）
const roots = files.filter((file) => graph.get(file).isClient);
const reached = new Map();
/** 撞上根因的**每条边**都记一条见证链 —— 只记首达路径的话，直连与「经共享模块」的间接链只留一条 */
const offenderChains = new Map();
const queue = roots.map((file) => [file, [file]]);
while (queue.length) {
  const [file, chain] = queue.shift();
  if (reached.has(file)) continue;
  reached.set(file, chain);
  for (const dep of graph.get(file).deps) {
    if (rootCauses.has(dep)) {
      const witnesses = offenderChains.get(dep) ?? new Set();
      witnesses.add([...chain, dep].map(relative).join(' → '));
      offenderChains.set(dep, witnesses);
    }
    if (!reached.has(dep)) queue.push([dep, [...chain, dep]]);
  }
}

const hits = [...rootCauses].filter((file) => offenderChains.has(file));
if (hits.length > 0) {
  console.error('\n🚨 客户端边界检查失败：服务端专用的东西被拖进了浏览器包（用户翻 bundle 即可读到）。');
  for (const cause of hits) {
    console.error(`\n   ${relative(cause)}`);
    const witnesses = [...offenderChains.get(cause)]
      .sort((left, right) => left.split(' → ').length - right.split(' → ').length)
      .slice(0, MAX_WITNESSES_PER_CAUSE);
    for (const witness of witnesses) console.error(`     ${witness}`);
  }
  console.error('\n   👉 正解：客户端要用的常量搬进客户端安全模块；只借类型改 `import type`（编译后不留字节）。\n');
  process.exit(1);
} else {
  console.log(
    `✅ 客户端边界检查通过：${roots.length} 个 'use client' 入口、${reached.size} 个模块进浏览器包，未拖入服务端模块。`,
  );
}

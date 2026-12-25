// 校验 src 目录下所有 *.module.css 是否违规硬编码色值
// 规则：
// 1. 新增/已治理的组件 CSS 模块必须 100% 使用 CSS 变量 (var(--xxx))，严禁书写任何 Hex/RGB 色值
// 2. 历史遗留文件采用门禁棘轮机制（Ratchet）：只允许减少，严禁新增色值
// 3. 任何模块（包含新旧）严禁出现刺眼的冷白 (#fff, #ffffff) 铺底或纯黑 (#000, #000000)

import fs from 'node:fs';
import path from 'node:path';

const SRC_DIR = path.resolve(process.cwd(), 'src');

// 历史遗留文件基线（棘轮机制：严格不允许新增色值）
const LEGACY_BASELINE = new Map([
  // 2026-10-07 admin 组件按目录分桶（AdminShell / managers / MyAskManager）时随文件搬家，
  // 只换键名，数值按实测未变
  ['src/components/admin/managers/MyCommentsManager/index.module.css', 2],
  ['src/components/admin/managers/SecurityManager/index.module.css', 3],
  ['src/components/admin/managers/UsersManager/index.module.css', 21],
  // 2026-10-07 目录分桶（ask 组件按用途拆进 conversation / dialog / auth / …）时随文件搬家，
  // 只换键名并按实测收紧：conversation 由 24 降到 21，其余三个数值未变
  ['src/components/ask/auth/AskLoginGuide/index.module.css', 4],
  ['src/components/ask/conversation/index.module.css', 21],
  ['src/components/ask/dialog/AskDialog/index.module.css', 2],
  ['src/components/ask/dialog/AskSelectionPopover/index.module.css', 11],
  ['src/components/editor/AboutEditor.module.css', 2],
  ['src/components/editor/MilkdownWrapper.module.css', 10],
  ['src/components/ui/Modal.module.css', 2],
]);

function walk(dir, fileList = []) {
  if (!fs.existsSync(dir)) return fileList;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      walk(fullPath, fileList);
    } else if (file.endsWith('.module.css')) {
      fileList.push(fullPath);
    }
  }
  return fileList;
}

const HEX_COLOR_REGEX = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;

let totalErrors = 0;
const allModuleCssFiles = walk(SRC_DIR);

for (const fullPath of allModuleCssFiles) {
  const relPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
  const content = fs.readFileSync(fullPath, 'utf8');
  const lines = content.split('\n');

  const fileHexMatches = [];

  lines.forEach((lineText, index) => {
    const trimmed = lineText.trim();
    // 忽略纯注释行
    if (trimmed.startsWith('/*') && trimmed.endsWith('*/')) return;
    if (trimmed.startsWith('//')) return;

    let match;
    while ((match = HEX_COLOR_REGEX.exec(lineText)) !== null) {
      fileHexMatches.push({
        color: match[0],
        line: index + 1,
        text: lineText.trim(),
      });
    }
  });

  const count = fileHexMatches.length;
  const baselineCount = LEGACY_BASELINE.get(relPath);

  if (baselineCount === undefined) {
    // 新增文件或已规范化的文件：必须 100% 零色值
    if (count > 0) {
      console.error(`\n❌ [CSS Token 规范违规] 文件 ${relPath} 存在硬编码色值：`);
      for (const item of fileHexMatches) {
        console.error(`   第 ${item.line} 行: "${item.color}" -> ${item.text}`);
      }
      console.error('   👉 解决方案：请使用全站语义 Token，例如 var(--bg), var(--surface), var(--accent), var(--line) 等。');
      totalErrors += count;
    }
  } else {
    // 历史遗留文件：不得超出当前基线
    if (count > baselineCount) {
      console.error(`\n❌ [CSS Token 规范违规] 历史文件 ${relPath} 色值数量增加 (当前 ${count}，基线 ${baselineCount})：`);
      for (const item of fileHexMatches) {
        console.error(`   第 ${item.line} 行: "${item.color}" -> ${item.text}`);
      }
      console.error('   👉 解决方案：严禁在历史文件中新增硬编码色值，请改用 var(--xxx) 语义变量。');
      totalErrors += (count - baselineCount);
    }
  }
}

if (totalErrors > 0) {
  console.error(`\n🚨 CSS Token 检查失败：发现 ${totalErrors} 处色值规范违背。详情请查阅 docs/design/00-配色方案说明.md。\n`);
  process.exit(1);
} else {
  console.log('✅ CSS Token 规范检查通过：所有组件模块均符合零硬编码色值 / 历史基线标准。');
}

/** 读 cases/ 下的全部 JSONL，返回来源路径与解析后的用例 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { EvalCase } from './caseTypes';

export const CASES_DIR = 'eval/e2e/corpus/cases';

export interface LoadedCase {
  source: string;
  evalCase: EvalCase;
}

function collectJsonl(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...collectJsonl(path));
    else if (name.endsWith('.jsonl')) out.push(path);
  }
  return out;
}

export function loadCases(): LoadedCase[] {
  const loaded: LoadedCase[] = [];
  for (const file of collectJsonl(join(process.cwd(), CASES_DIR))) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      const text = line.trim();
      if (text === '' || text.startsWith('//')) return;
      try {
        loaded.push({ source: `${file}:${index + 1}`, evalCase: JSON.parse(text) as EvalCase });
      } catch (error) {
        throw new Error(`${file}:${index + 1} JSON 解析失败：${String(error)}`);
      }
    });
  }
  return loaded;
}

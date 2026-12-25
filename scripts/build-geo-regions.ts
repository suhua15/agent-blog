/**
 * 生成游客归属地词典：把上游 ip2region 的 IPv4 文本源（sip|eip|国家|省|市|isp|code）
 * 转成 `data/geoip-regions.json`（names + 扁平区间数组）。产物不进 git，部署时生成；
 * 默认按固定 commit 下载，`--source` 可指定本地文件；国内保留省/市，国外只保留国家。
 */
import fs from 'node:fs';
import path from 'node:path';

const PINNED_COMMIT = '90ffc814a235c539d554a55fa01593769cbecf1f';
const SOURCE_URL = `https://raw.githubusercontent.com/lionsoul2014/ip2region/${PINNED_COMMIT}/data/ipv4_source.txt`;
const OUTPUT_FILE = path.join(process.cwd(), 'data', 'geoip-regions.json');
const MAX_RANGES = 2_000_000;

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.');
  if (parts.length !== 4) throw new Error(`非法 IPv4：${ip}`);
  let value = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) throw new Error(`非法 IPv4：${ip}`);
    value = value * 256 + octet;
  }
  return value;
}

function cleanPlace(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' || trimmed === '0' || trimmed === 'Reserved' ? null : trimmed;
}

async function readSource(): Promise<string> {
  const sourceIndex = process.argv.indexOf('--source');
  if (sourceIndex !== -1) {
    const file = process.argv[sourceIndex + 1];
    if (!file) throw new Error('--source 缺少文件路径');
    return fs.promises.readFile(file, 'utf8');
  }
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error(`下载失败：${response.status} ${SOURCE_URL}`);
  return response.text();
}

async function main(): Promise<void> {
  const text = await readSource();
  const lines = text.split('\n');

  const names: string[] = [''];
  const nameIndex = new Map<string, number>();
  const nameOf = (value: string | null): number => {
    if (!value) return 0;
    const existing = nameIndex.get(value);
    if (existing !== undefined) return existing;
    const index = names.length;
    names.push(value);
    nameIndex.set(value, index);
    return index;
  };

  const flat: number[] = [];
  let rangeCount = 0;
  let previousEnd = -1;

  for (const line of lines) {
    if (!line) continue;
    const fields = line.split('|');
    if (fields.length < 5) continue;

    const start = ipv4ToInt(fields[0]);
    const end = ipv4ToInt(fields[1]);
    const country = cleanPlace(fields[2]);
    const domestic = country === '中国';
    const province = domestic ? cleanPlace(fields[3]) : null;
    const city = domestic ? cleanPlace(fields[4]) : null;

    if (start > end) throw new Error(`区间倒置：${fields[0]}`);
    if (start <= previousEnd) throw new Error(`区间未按序或重叠：${fields[0]}`);
    previousEnd = end;

    const countryIndex = nameOf(country);
    const provinceIndex = nameOf(province);
    const cityIndex = nameOf(city);

    const last = flat.length - 5;
    if (last >= 0 && flat[last + 1] + 1 === start && flat[last + 2] === countryIndex
      && flat[last + 3] === provinceIndex && flat[last + 4] === cityIndex) {
      flat[last + 1] = end;
      continue;
    }
    flat.push(start, end, countryIndex, provinceIndex, cityIndex);
    rangeCount += 1;
    if (rangeCount > MAX_RANGES) throw new Error('区间数超出预期，源文件可能变了');
  }

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  const payload = JSON.stringify({ version: 1, builtAt: new Date().toISOString(), names, ranges: flat });
  fs.writeFileSync(OUTPUT_FILE, payload);

  const bytes = Buffer.byteLength(payload);
  console.log(`[geo] 写出 ${OUTPUT_FILE}`);
  console.log(`[geo] 区间 ${rangeCount} 条，名称 ${names.length - 1} 个，体积 ${(bytes / 1e6).toFixed(1)} MB`);
}

void main().catch((error) => {
  console.error('[geo] 生成失败：', error);
  process.exitCode = 1;
});

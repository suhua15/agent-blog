import fs from 'node:fs';
import path from 'node:path';

/**
 * 游客 IP 归属地查询：读构建期导出的 `data/geoip-regions.json`（names 字符串表 + 扁平区间数组）。
 * 首次调用时解析一次并常驻；文件缺失 / 解析失败 → 返回 null（游客照常可用，只是归属地为空）。
 */
export interface GeoRegion {
  country: string;
  province: string | null;
  city: string | null;
}

interface RegionTable {
  names: string[];
  /** 每 5 个数字一条：start、end、countryIdx、provinceIdx、cityIdx；下标 0 = 空 */
  ranges: Uint32Array;
}

const RECORD_SIZE = 5;
const DEFAULT_FILE = path.join(process.cwd(), 'data', 'geoip-regions.json');

let table: RegionTable | null = null;
let loadFailed = false;

function loadTable(): RegionTable | null {
  if (table) return table;
  if (loadFailed) return null;

  const file = process.env.GEO_REGION_FILE || DEFAULT_FILE;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { names: string[]; ranges: number[] };
    if (!Array.isArray(parsed.names) || !Array.isArray(parsed.ranges)) throw new Error('字段缺失');
    if (parsed.ranges.length % RECORD_SIZE !== 0) throw new Error('区间长度不是 5 的倍数');
    table = { names: parsed.names, ranges: Uint32Array.from(parsed.ranges) };
    return table;
  } catch (error) {
    loadFailed = true;
    console.warn('[Guest Geo] 归属地词典不可用，游客归属地降级为空', { file, error });
    return null;
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/** 查归属地：IPv6 与查不到都返回 null */
export function lookupRegion(ip: string): GeoRegion | null {
  const loaded = loadTable();
  if (!loaded) return null;

  const value = ipv4ToInt(ip);
  if (value === null) return null;

  const { names, ranges } = loaded;
  let low = 0;
  let high = ranges.length / RECORD_SIZE - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const offset = middle * RECORD_SIZE;
    if (value < ranges[offset]) {
      high = middle - 1;
    } else if (value > ranges[offset + 1]) {
      low = middle + 1;
    } else {
      const country = names[ranges[offset + 2]] ?? '';
      if (!country) return null;
      return {
        country,
        province: names[ranges[offset + 3]] || null,
        city: names[ranges[offset + 4]] || null,
      };
    }
  }
  return null;
}

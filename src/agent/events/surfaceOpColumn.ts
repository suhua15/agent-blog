/** `surfaceOp` 列的形状与校验（**唯一定义处**）：列是 `Json?`，序列化由 Prisma 做，这里只管对象长什么样 */

/** surface 行的并入语义：`append` 追加；`replace` 按 `sourceEventSeqs` 摘节点、插到 `startSeq` 之前 */
export type SurfaceOp = { op: 'append' } | { op: 'replace'; startSeq: number; endSeq: number };

/** 把列值归成 `SurfaceOp`：`{op:'append'}` 直接收下，`{op:'replace'}` 还要求两个端点都是非负整数；其余（`null` / 字符串 / 数组 / 缺端点）一律 `null` */
export function parseSurfaceOp(value: unknown): SurfaceOp | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.op === 'append') return { op: 'append' };
  if (record.op === 'replace' && isCount(record.startSeq) && isCount(record.endSeq)) {
    return { op: 'replace', startSeq: record.startSeq, endSeq: record.endSeq };
  }
  return null;
}

/** 原样返回入参；非 `null` 且形状不合法时抛错 —— 写库前调用，让写侧当场失败而不是等读侧丢行 */
export function assertSurfaceOp(value: SurfaceOp | null): SurfaceOp | null {
  if (value === null) return null;
  if (parseSurfaceOp(value) === null) throw new Error(`surfaceOp 形状非法：${JSON.stringify(value)}`);
  return value;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

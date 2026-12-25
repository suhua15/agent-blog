/**
 * 「准入 / 轮速率 / 发信」六条闸的**可配数值**（`Setting` 一行一值，改完即生效、不必发版）：判定处各读一次即可
 * （都不在热路径上高频读）。取值与额度配置**故意不同**：这里允许 0（0 = 关掉这一档 —— 被刷时后台一个输入框
 * 就能关注册或停问答）；缺项 / 写坏 / 未知字段一律整体回落代码缺省并打日志。
 */

import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import type { PrismaClient } from '@/generated/prisma/client';

/** 只声明本模块用到的那一项能力：单例、事务客户端与探针替身都满足它（手法同 `ToolUsageStore`） */
export type GateSettingsDbClient = Pick<PrismaClient, 'setting'>;

export const GATE_SETTING_KEYS = {
  /** 全站发信 · 每分钟（治突刺：邮件商风控按分钟看域名声誉） */
  sendPerMinute: 'auth.sendPerMinute',
  /** 全站发信 · 每小时 */
  sendPerHour: 'auth.sendPerHour',
  /** 全站发信 · 每天 */
  sendPerDay: 'auth.sendPerDay',
  /** 激活名额 · 每小时（滚动 60 分钟） */
  activationPerHour: 'auth.activationPerHour',
  /** 激活名额 · 每天（东八区自然日） */
  activationPerDay: 'auth.activationPerDay',
  /** 每账号问答轮速率 · 每分钟（P0-26；0 = 停掉问答） */
  turnsPerMinute: 'ask.turnsPerMinute',
} as const;

export interface GateSettings {
  sendPerMinute: number;
  sendPerHour: number;
  sendPerDay: number;
  activationPerHour: number;
  activationPerDay: number;
  /** 每账号每分钟最多几轮问答 —— 与 P0-23 的并发闸（在飞 ≤3）是两个轴，别合成一个开关 */
  turnsPerMinute: number;
}

/** 代码缺省的那一份（`Setting` 一行都没配时生效；后台拿它显示「跟随缺省」） */
export const DEFAULT_GATE_SETTINGS: GateSettings = {
  sendPerMinute: 20,
  sendPerHour: 100,
  sendPerDay: 200,
  activationPerHour: 20,
  activationPerDay: 100,
  turnsPerMinute: 20,
};

/** 单值解析：**非负整数**（0 = 关）；缺项回落缺省，写坏 / 出界回落缺省**并打日志**（静默回落会掩盖配置事故） */
function parseGateLimit(raw: string | null | undefined, fallback: number, key: string): number {
  if (raw === null || raw === undefined || raw.trim() === '') return fallback;

  const parsed = Number(raw);
  if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;

  console.warn('[Auth Gate] 闸值不是非负整数，已回退代码缺省', { key, raw, fallback });
  return fallback;
}

/** 读当前生效的六条闸值（一次 `findMany`，不做进程内缓存 ⇒ 改完即生效） */
export async function readGateSettings(
  client: GateSettingsDbClient = prisma,
): Promise<GateSettings> {
  const rows = await client.setting.findMany({
    where: { key: { in: Object.values(GATE_SETTING_KEYS) } },
    select: { key: true, value: true },
  });
  const valueByKey = new Map(rows.map((row) => [row.key, row.value]));

  return {
    sendPerMinute: parseGateLimit(
      valueByKey.get(GATE_SETTING_KEYS.sendPerMinute),
      DEFAULT_GATE_SETTINGS.sendPerMinute,
      GATE_SETTING_KEYS.sendPerMinute,
    ),
    sendPerHour: parseGateLimit(
      valueByKey.get(GATE_SETTING_KEYS.sendPerHour),
      DEFAULT_GATE_SETTINGS.sendPerHour,
      GATE_SETTING_KEYS.sendPerHour,
    ),
    sendPerDay: parseGateLimit(
      valueByKey.get(GATE_SETTING_KEYS.sendPerDay),
      DEFAULT_GATE_SETTINGS.sendPerDay,
      GATE_SETTING_KEYS.sendPerDay,
    ),
    activationPerHour: parseGateLimit(
      valueByKey.get(GATE_SETTING_KEYS.activationPerHour),
      DEFAULT_GATE_SETTINGS.activationPerHour,
      GATE_SETTING_KEYS.activationPerHour,
    ),
    activationPerDay: parseGateLimit(
      valueByKey.get(GATE_SETTING_KEYS.activationPerDay),
      DEFAULT_GATE_SETTINGS.activationPerDay,
      GATE_SETTING_KEYS.activationPerDay,
    ),
    turnsPerMinute: parseGateLimit(
      valueByKey.get(GATE_SETTING_KEYS.turnsPerMinute),
      DEFAULT_GATE_SETTINGS.turnsPerMinute,
      GATE_SETTING_KEYS.turnsPerMinute,
    ),
  };
}

const GATE_FIELD_NAMES: Array<keyof GateSettings> = [
  'sendPerMinute',
  'sendPerHour',
  'sendPerDay',
  'activationPerHour',
  'activationPerDay',
  'turnsPerMinute',
];

/**
 * 校验后台提交的整份闸值（全量覆盖）。未知字段一律判失败 —— 打错键名若被静默忽略，
 * 站长看到的是「保存成功但一点没生效」。
 */
export function parseAndValidateGateSettings(
  value: unknown,
): { ok: true; settings: GateSettings } | { ok: false; problems: string[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, problems: ['配置必须是一个对象'] };
  }

  const record = value as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(record)) {
    if (!GATE_FIELD_NAMES.includes(key as keyof GateSettings)) problems.push(`未知字段 ${key}`);
  }

  const parsed: Partial<GateSettings> = {};
  for (const name of GATE_FIELD_NAMES) {
    const raw = record[name];
    // 0 合法：这一档全关
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
      problems.push(`${name} 必须是 ≥ 0 的整数（0 表示关掉这一档）`);
      continue;
    }
    parsed[name] = raw;
  }

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, settings: parsed as GateSettings };
}

/** 整体覆盖保存：六行 `Setting` 一个事务写下去，再把「谁 / 何时 / 旧值 → 新值」打进日志（留痕） */
export async function saveGateSettings(
  next: GateSettings,
  actor: { id: string; name: string },
): Promise<void> {
  const previous = await readGateSettings();
  const rows = GATE_FIELD_NAMES.map((name) => ({
    key: GATE_SETTING_KEYS[name],
    value: String(next[name]),
  }));

  await runWithWriteRetry('gateSettings.save', () =>
    prisma.$transaction(
      rows.map((row) =>
        prisma.setting.upsert({ where: { key: row.key }, update: { value: row.value }, create: row }),
      ),
    ),
  );

  const changes = GATE_FIELD_NAMES.filter((name) => previous[name] !== next[name]).map(
    (name) => `${name}: ${previous[name]} → ${next[name]}`,
  );

  console.info('[Auth Gate] 闸值已更新', {
    by: `${actor.name}(${actor.id})`,
    at: new Date().toISOString(),
    changes,
  });
}

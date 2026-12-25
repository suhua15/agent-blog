/**
 * 免费模型池与 RAG embedding 的 Key 运维工具：只打印尾部掩码，**绝不打印明文**。
 *
 *   check    体检：加密层自检 + 逐条报告 Key 取不取得得到（默认命令）
 *   rotate   一键轮换主密钥：库里的密文当场换新钥匙（**有停机窗口** —— 旧进程只认得旧钥匙，重起前模型与语义通道都不可用）
 *   prepare  无停机轮换 ①：生成新主密钥写入 .env，旧值转为 ASK_MODEL_SECRET_PREV
 *   reseal   无停机轮换 ②（重起进程后跑）：把旧版本密文用当前主密钥重封
 *   finish   无停机轮换 ③：确认没有遗留的旧版本密文，再移除 ASK_MODEL_SECRET_PREV
 *
 * 运行：pnpm exec tsx scripts/model-keys.ts <命令>
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '../src/generated/prisma/client';
import type { Prisma } from '../src/generated/prisma/client';
import {
  maskModelKey,
  openModelKey,
  resolveModelApiKey,
  sealModelKey,
} from '@/agent/models/apiKey';
import { RAG_EMBEDDING_SETTING_KEY } from '@/agent/rag/embedding/config';

const ENV_PATH = '.env';
const CURRENT_KEY_ENV = 'ASK_MODEL_SECRET';
const PREVIOUS_KEY_ENV = 'ASK_MODEL_SECRET_PREV';
const MASTER_KEY_BYTES = 32;

let envBackedUp = false;

/** 把 .env 读进 process.env（脚本不经 Next.js 启动，不会自动加载；已存在的真实环境变量优先） */
function loadEnvFile(): void {
  let text: string;
  try {
    text = readFileSync(ENV_PATH, 'utf8');
  } catch {
    console.log('[提示] 没有读到 .env，只用当前进程环境变量判断');
    return;
  }

  for (const line of text.split('\n')) {
    const matched = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!matched) continue;

    const name = matched[1];
    const value = matched[2].trim().replace(/^["']|["']$/g, '');
    if (!process.env[name]) process.env[name] = value;
  }
}

/** 就地替换 / 删除 / 追加一行，其余内容逐字保留（`.env*` 在 .gitignore 内，备份不会被提交） */
function setEnvValue(name: string, value: string | null): void {
  if (!envBackedUp) {
    const backupPath = `${ENV_PATH}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(ENV_PATH, backupPath);
    console.log(`[备份] 改前的 .env 已存到 ${backupPath}`);
    envBackedUp = true;
  }

  const text = readFileSync(ENV_PATH, 'utf8');
  const linePattern = new RegExp(`^\\s*${name}\\s*=.*$`, 'm');
  const nextLine = value === null ? '' : `${name}="${value}"`;
  const updated = linePattern.test(text)
    ? text.replace(linePattern, nextLine)
    : `${text.replace(/\n+$/, '')}\n${nextLine}\n`;

  writeFileSync(ENV_PATH, updated.replace(/\n{3,}/g, '\n\n'));
}

function requireCurrentKey(): string {
  const current = process.env[CURRENT_KEY_ENV]?.trim();
  if (!current) throw new Error(`${CURRENT_KEY_ENV} 未配置：先跑 prepare 或在 .env 里配好主密钥`);
  return current;
}

function versionOf(masterKey: string): string {
  return masterKey.split(':')[0];
}

function nextVersionName(version: string): string {
  const matched = /^k(\d+)$/.exec(version);
  return matched ? `k${Number(matched[1]) + 1}` : `k${Date.now()}`;
}

function generateMasterKey(version: string): string {
  return `${version}:${randomBytes(MASTER_KEY_BYTES).toString('base64')}`;
}

/** 自检：这把主密钥能封也能解。不通过就绝不写 .env、绝不落库 */
function assertKeyUsable(masterKey: string): void {
  const savedCurrent = process.env[CURRENT_KEY_ENV];
  const savedPrevious = process.env[PREVIOUS_KEY_ENV];
  process.env[CURRENT_KEY_ENV] = masterKey;
  delete process.env[PREVIOUS_KEY_ENV];

  try {
    const probe = `probe-${randomUUID()}`;
    if (openModelKey(sealModelKey(probe)) !== probe) {
      throw new Error(`主密钥 ${versionOf(masterKey)} 自检失败：封了却解不回`);
    }
  } finally {
    if (savedCurrent === undefined) delete process.env[CURRENT_KEY_ENV];
    else process.env[CURRENT_KEY_ENV] = savedCurrent;
    if (savedPrevious === undefined) delete process.env[PREVIOUS_KEY_ENV];
    else process.env[PREVIOUS_KEY_ENV] = savedPrevious;
  }
}

/** 加密层自检：密封→解密往返 + 篡改密文必须报错（探针是随机串，不是真 Key） */
function selfCheck(version: string): void {
  const probe = `probe-${randomUUID()}`;
  const sealed = sealModelKey(probe);

  if (openModelKey(sealed) !== probe) {
    console.log('[失败] 加密层自检失败：刚密封的密文解不回原值');
    return;
  }

  const segments = sealed.split(':');
  const tamperedBody = segments[3].split('');
  tamperedBody[0] = tamperedBody[0] === 'A' ? 'B' : 'A';
  const tampered = [segments[0], segments[1], segments[2], tamperedBody.join('')].join(':');

  try {
    openModelKey(tampered);
    console.log('[失败] 加密层自检失败：篡改密文竟解密成功（GCM 认证没生效）');
  } catch {
    console.log(`[正常] 加密层自检通过（往返 + 篡改检测），版本前缀 "${version}"`);
  }
}

function loadCipherRows(prisma: PrismaClient) {
  return prisma.askFreeModel.findMany({
    where: { apiKeyEnc: { not: null } },
    orderBy: [{ sort: 'desc' }],
  });
}

interface RagSettingState {
  parsed: Record<string, unknown>;
  cipher: string | null;
}

/** 读取 RAG 配置；只取密文，不把明文带进日志。 */
async function loadRagSetting(prisma: PrismaClient): Promise<RagSettingState | null> {
  const row = await prisma.setting.findUnique({ where: { key: RAG_EMBEDDING_SETTING_KEY } });
  if (row === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    throw new Error('RAG 配置不是合法 JSON，先修好再轮换主密钥');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('RAG 配置不是对象，先修好再轮换主密钥');
  }

  const cipherValue = (parsed as Record<string, unknown>).apiKeyEnc;
  const cipher = typeof cipherValue === 'string' && cipherValue.trim() !== '' ? cipherValue : null;
  return { parsed: parsed as Record<string, unknown>, cipher };
}

interface CipherEntry {
  label: string;
  cipher: string;
  resolve: () => string | null;
  update: (resealed: string) => Prisma.PrismaPromise<unknown>;
}

/** 模型池与 RAG 配置里的密文统一成可检查、可重封的条目。 */
async function loadCipherEntries(prisma: PrismaClient): Promise<CipherEntry[]> {
  const models = await loadCipherRows(prisma);
  const entries: CipherEntry[] = models.map((model) => ({
    label: model.displayName,
    cipher: model.apiKeyEnc ?? '',
    resolve: () => resolveModelApiKey(model),
    update: (resealed) =>
      prisma.askFreeModel.update({ where: { id: model.id }, data: { apiKeyEnc: resealed } }),
  }));

  const rag = await loadRagSetting(prisma);
  if (rag !== null && rag.cipher !== null) {
    entries.push({
      label: 'RAG embedding（ask_rag_embedding）',
      cipher: rag.cipher,
      resolve: () => {
        try {
          const plaintext = openModelKey(rag.cipher ?? '').trim();
          return plaintext || null;
        } catch {
          return null;
        }
      },
      update: (resealed) =>
        prisma.setting.update({
          where: { key: RAG_EMBEDDING_SETTING_KEY },
          data: { value: JSON.stringify({ ...rag.parsed, apiKeyEnc: resealed }) },
        }),
    });
  }

  return entries;
}

/** 把版本不是 current 的密文重封为 current：全部自验通过才一次性写库（一次事务，不写半吊子） */
async function resealStaleRows(
  prisma: PrismaClient,
  currentVersion: string,
): Promise<{ resealed: number; stale: number }> {
  const entries = await loadCipherEntries(prisma);
  const updates = [];
  let stale = 0;

  for (const entry of entries) {
    const storedVersion = entry.cipher.split(':')[0];
    if (storedVersion === currentVersion) continue;
    stale += 1;

    const plaintext = entry.resolve();
    if (plaintext === null) {
      console.log(`[失败] ${entry.label} 的密文解不开（缺 ${storedVersion} 那把钥匙）`);
      continue;
    }

    const resealed = sealModelKey(plaintext);
    if (openModelKey(resealed) !== plaintext) {
      console.log(`[失败] ${entry.label} 重封后自验不通过，已跳过（未写库）`);
      continue;
    }

    updates.push(entry.update(resealed));
    console.log(`[重封] ${entry.label} ${storedVersion} → ${currentVersion}，掩码 ${maskModelKey(plaintext)}`);
  }

  if (updates.length > 0) await prisma.$transaction(updates);
  return { resealed: updates.length, stale };
}

async function check(): Promise<void> {
  const current = requireCurrentKey();
  const currentVersion = versionOf(current);
  console.log(`[正常] ${CURRENT_KEY_ENV} 已配置，版本前缀 "${currentVersion}"`);

  const previous = process.env[PREVIOUS_KEY_ENV]?.trim();
  if (previous) {
    console.log(`[提示] ${PREVIOUS_KEY_ENV} 仍在（版本 ${versionOf(previous)}）：轮换没跑完，跑 reseal 或 finish`);
  }

  selfCheck(currentVersion);

  const prisma = new PrismaClient();
  try {
    const models = await prisma.askFreeModel.findMany({ orderBy: [{ sort: 'desc' }] });
    if (models.length === 0) {
      console.log('[提示] 池内没有任何条目');
    }

    for (const model of models) {
      const apiKey = resolveModelApiKey(model);
      if (!apiKey) {
        console.log(`[失败] ${model.displayName} 取不到 Key —— 该条会被路由跳过（可能整站 503）`);
        continue;
      }

      const storedVersion = (model.apiKeyEnc ?? '').split(':')[0];
      const stale = storedVersion !== currentVersion;

      console.log(
        `[${stale ? '待迁' : '正常'}] ${model.displayName} 密文版本 ${storedVersion}，掩码 ${maskModelKey(apiKey)}` +
          (stale ? '（跑 reseal 迁移）' : ''),
      );
    }

    const rag = await loadRagSetting(prisma);
    if (rag === null) {
      console.log('[提示] RAG embedding 未配置');
    } else if (rag.cipher === null) {
      console.log('[提示] RAG embedding 未保存 Key');
    } else {
      let apiKey: string | null = null;
      try {
        apiKey = openModelKey(rag.cipher).trim() || null;
      } catch {
        apiKey = null;
      }
      if (apiKey === null) {
        console.log('[失败] RAG embedding 取不到 Key —— 语义检索会退纯关键词');
      } else {
        const storedVersion = rag.cipher.split(':')[0];
        const stale = storedVersion !== currentVersion;
        console.log(
          `[${stale ? '待迁' : '正常'}] RAG embedding 密文版本 ${storedVersion}，掩码 ${maskModelKey(apiKey)}` +
            (stale ? '（跑 reseal 迁移）' : ''),
        );
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function rotate(): Promise<void> {
  const current = requireCurrentKey();
  if (process.env[PREVIOUS_KEY_ENV]?.trim()) {
    throw new Error(`检测到 ${PREVIOUS_KEY_ENV}：上一次轮换还没收尾，先跑 reseal 或 finish`);
  }

  const nextMasterKey = generateMasterKey(nextVersionName(versionOf(current)));
  assertKeyUsable(nextMasterKey);
  const nextVersion = versionOf(nextMasterKey);

  // 内存里临时把「当前 = 新钥匙、上一代 = 旧钥匙」：于是解老密文用旧钥匙、封新密文用新钥匙
  process.env[CURRENT_KEY_ENV] = nextMasterKey;
  process.env[PREVIOUS_KEY_ENV] = current;

  const prisma = new PrismaClient();
  try {
    const { resealed, stale } = await resealStaleRows(prisma, nextVersion);

    if (stale > 0 && resealed === 0) {
      throw new Error(`有 ${stale} 条旧密文解不开，.env 未改动（先确认缺哪把钥匙）`);
    }

    if (resealed < stale) {
      // 库里已混着两个版本：把两把钥匙都写进 .env，重起后哪个版本都能解
      setEnvValue(CURRENT_KEY_ENV, current);
      setEnvValue(PREVIOUS_KEY_ENV, nextMasterKey);
      throw new Error(
        `只重封成功 ${resealed}/${stale} 条，库里混着两个版本：已把两把钥匙都写进 .env，请重起进程后跑 reseal 让库与 .env 对齐`,
      );
    }

    setEnvValue(CURRENT_KEY_ENV, nextMasterKey);
    setEnvValue(PREVIOUS_KEY_ENV, null);
    console.log(`[完成] 已用 ${nextVersion} 重封 ${resealed} 条，.env 已更新为新主密钥`);
    console.log('[重要] 必须重起进程：旧进程只认得上一代钥匙，重起前模型与语义通道都不可用');
  } finally {
    await prisma.$disconnect();
  }
}

async function prepare(): Promise<void> {
  const current = requireCurrentKey();
  if (process.env[PREVIOUS_KEY_ENV]?.trim()) {
    throw new Error(`检测到 ${PREVIOUS_KEY_ENV}：上一次轮换还没收尾，先跑 reseal 或 finish`);
  }

  const nextMasterKey = generateMasterKey(nextVersionName(versionOf(current)));
  assertKeyUsable(nextMasterKey);

  setEnvValue(CURRENT_KEY_ENV, nextMasterKey);
  setEnvValue(PREVIOUS_KEY_ENV, current);
  console.log(
    `[完成] 新主密钥 ${versionOf(nextMasterKey)} 已写入 .env，旧值转为 ${PREVIOUS_KEY_ENV}（两把钥匙并存）`,
  );
  console.log('下一步：重起进程（让它同时认得两把钥匙），然后跑 reseal');
}

async function reseal(): Promise<void> {
  const current = requireCurrentKey();
  if (!process.env[PREVIOUS_KEY_ENV]?.trim()) {
    console.log(`[提示] 没有 ${PREVIOUS_KEY_ENV}：只能重封当前钥匙解得开的密文`);
  }

  const prisma = new PrismaClient();
  try {
    const currentVersion = versionOf(current);
    const { resealed, stale } = await resealStaleRows(prisma, currentVersion);

    if (stale === 0) {
      console.log('[完成] 没有旧版本密文，无需重封');
      return;
    }
    if (resealed < stale) {
      throw new Error(`只重封成功 ${resealed}/${stale} 条：先补齐缺的旧主密钥再跑一次`);
    }
    console.log(`[完成] 已重封 ${resealed} 条为 ${currentVersion}；确认免费通道正常后可跑 finish`);
  } finally {
    await prisma.$disconnect();
  }
}

async function finish(): Promise<void> {
  const current = requireCurrentKey();
  const currentVersion = versionOf(current);
  const prisma = new PrismaClient();

  try {
    const entries = await loadCipherEntries(prisma);
    const stale = entries.filter((entry) => entry.cipher.split(':')[0] !== currentVersion);
    if (stale.length > 0) {
      throw new Error(`还有 ${stale.length} 条密文不是 ${currentVersion} 版本：先跑 reseal 迁完再收尾`);
    }

    const broken = entries.filter((entry) => entry.resolve() === null);
    if (broken.length > 0) {
      throw new Error(`有解不开的条目（${broken.map((entry) => entry.label).join('、')}）：先修好再移除旧主密钥`);
    }

    if (!process.env[PREVIOUS_KEY_ENV]?.trim()) {
      console.log(`[完成] 没有 ${PREVIOUS_KEY_ENV}，无需移除`);
      return;
    }

    setEnvValue(PREVIOUS_KEY_ENV, null);
    console.log(`[完成] 已移除 ${PREVIOUS_KEY_ENV}：库存密文全部是 ${currentVersion}，旧钥匙从此失效（预期）`);
    console.log('[提示] 重起进程让 .env 生效');
  } finally {
    await prisma.$disconnect();
  }
}

const COMMAND_BY_NAME: Record<string, () => Promise<void>> = {
  check,
  rotate,
  prepare,
  reseal,
  finish,
};

async function main(): Promise<void> {
  loadEnvFile();

  const command = process.argv[2] ?? 'check';
  const run = COMMAND_BY_NAME[command];
  if (!run) {
    console.log(`未知命令 "${command}"；可用：${Object.keys(COMMAND_BY_NAME).join(' / ')}`);
    process.exitCode = 1;
    return;
  }

  await run();
}

main().catch((error) => {
  console.error(`[中止] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});

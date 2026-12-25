import { prisma } from '@/lib/prisma';
import { resolveModelApiKey } from './apiKey';
import type { AskFreeModel, Prisma } from '@/generated/prisma/client';

export interface RoutedModelResult {
  model: AskFreeModel;
  apiKey: string;
  baseUrl: string;
}

/**
 * 数据库操作客户端联合类型（支持单例及事务客户端）
 */
export type DbClient = Prisma.TransactionClient | typeof prisma;

/**
 * 免费模型路由：一次查询，返回按剩余可用容量排好序的候选（空数组 = 一条都不可用）
 *
 * 滤掉耗尽条目与解不开 Key 的条目后按剩余容量降序；`limit` 给了就最多返回这么多条（只解必要的那几条 Key）。
 * 开轮路由用 `limit: 1` 取最大余量那条；failover 不传 `limit`，拿整组。
 */
export async function listAvailableFreeModels(
  client: DbClient = prisma,
  options: { limit?: number } = {},
): Promise<RoutedModelResult[]> {
  const limit = options.limit ?? Number.POSITIVE_INFINITY;

  const models = await client.askFreeModel.findMany({
    where: {
      enabled: true,
    },
    orderBy: [{ sort: 'desc' }, { createdAt: 'asc' }],
  });

  const eligibleModels = models.filter((m) => m.monthlyUsedTokens < m.monthlyCapTokens);
  eligibleModels.sort((a, b) => {
    const remainingA = a.monthlyCapTokens - a.monthlyUsedTokens;
    const remainingB = b.monthlyCapTokens - b.monthlyUsedTokens;
    if (remainingA !== remainingB) {
      return remainingB - remainingA; // 降序
    }
    return b.sort - a.sort;
  });

  const available: RoutedModelResult[] = [];
  for (const item of eligibleModels) {
    // 凑够了limit条数后，直接返回，避免浪费性能
    if (available.length >= limit) break;

    const apiKey = resolveModelApiKey(item);
    if (apiKey) {
      available.push({
        model: item,
        apiKey,
        baseUrl: resolveChannelBaseUrl(item),
      });
    }
  }
  return available;
}

/** 条目实际请求的基地址：`baseUrl` 优先，其次按 provider 的官方端点（统一去掉尾部斜杠） */
export function resolveChannelBaseUrl(model: Pick<AskFreeModel, 'baseUrl' | 'provider'>): string {
  const byProvider =
    model.provider === 'dashscope'
      ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
      : model.provider === 'siliconflow'
        ? 'https://api.siliconflow.cn/v1'
        : model.provider === 'openrouter'
          ? 'https://openrouter.ai/api/v1'
          : 'https://api.openai.com/v1';

  const explicit = model.baseUrl?.trim();
  return (explicit ? explicit : byProvider).replace(/\/+$/, '');
}

/**
 * 按 id 取一条**仍然可用**的通道（会话钉住的那条 / 换通道的候选）
 *
 * 不可用（下架 / 池子额度用尽 / 解不开 Key）一律返回 `null` —— 调用方据此回正常路由：钉住是**偏好不是
 * 硬绑定**，否则会话会永久卡在一条已删除的模型上（§11.5）。
 */
export async function getFreeModelChannel(
  modelId: string,
  client: DbClient = prisma,
): Promise<RoutedModelResult | null> {
  const model = await client.askFreeModel.findUnique({ where: { id: modelId } });
  if (!model || !model.enabled || model.monthlyUsedTokens >= model.monthlyCapTokens) return null;

  const apiKey = resolveModelApiKey(model);
  if (!apiKey) return null;

  return { model, apiKey, baseUrl: resolveChannelBaseUrl(model) };
}

/**
 * 记录模型用量并在达到月度上限时自动熔断（原子 increment + 读回值判定）
 */
export async function recordModelUsage(client: DbClient, modelId: string, tokens: number): Promise<void> {
  const updated = await client.askFreeModel.update({
    where: { id: modelId },
    data: {
      monthlyUsedTokens: { increment: tokens },
    },
  });

  if (updated.enabled && updated.monthlyUsedTokens >= updated.monthlyCapTokens) {
    await client.askFreeModel.update({
      where: { id: modelId },
      data: { enabled: false },
    });
  }
}

/**
 * 通道级熔断（余额不足 / 鉴权失败触发）
 */
export async function disableModel(modelId: string, reason: string, client: DbClient = prisma): Promise<void> {
  await client.askFreeModel.update({
    where: { id: modelId },
    data: { enabled: false },
  });
  console.error('[Ask Channel Disabled]', { modelId, reason });
}

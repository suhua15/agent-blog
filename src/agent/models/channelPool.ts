import { prisma } from '@/lib/prisma';
import { getFreeModelChannel, listAvailableFreeModels } from '@/agent/models/router';
import { buildChannelUnavailableError } from '@/agent/upstream/upstreamClassify';
import { UpstreamRequestError } from '@/agent/upstream/upstreamRequestError';
import type { ModelRouteResult } from '@/agent/types';

/**
 * 通道池的**读取口**：候选枚举 + 通道 id → 三件套（Key + baseUrl + 型号）
 *
 * 「谁可以当候选」是池子策略（还剩多少容量、哪些已经试过），与「这一次请求怎么打」无关 ——
 * 抽成接口是为了让 failover 编排不必认识 prisma 与 router（它只依赖这个形状）。
 */
export interface ChannelPool {
  /** 候选通道 id：起点那条打头，其余按池子剩余容量从大到小（已去重，不会重复撞同一堵墙） */
  candidates(): Promise<string[]>;
  /**
   * 通道 id → 三件套；这条不在了（下架 / 用尽 / 解不开 Key）就抛 404 类错误，让 failover 换下一条
   *
   * ⚠️ 同一次调用里解析过的 id 必须能再解析一次并给回**同一条**：编排收尾要拿引擎那句「谁服务成功」
   * 回取三件套，重查一次池子可能已经换了人（Key 轮换 / 条目下架）。
   */
  resolve(channelId: string): Promise<ModelRouteResult>;
}

/**
 * 建一个**一次调用为期**的池子（缓存跟着它生灭）
 *
 * 缓存是必须的：`candidates()` 只吐 id，真正要用的是解析后的三件套 —— 同一个 id 在一次 failover 里
 * 会被取多次（起点 + 每次尝试 + 收尾回取），每次都读库既慢又会在两次之间读到不同的 Key。
 */
export function createChannelPool(startChannel: ModelRouteResult): ChannelPool {
  const cache = new Map<string, ModelRouteResult>([[startChannel.model.id, startChannel]]);

  return {
    /** 起点那条排头（它由开轮时的路由定下，不参与池子枚举）；其余按剩余容量从大到小 */
    async candidates(): Promise<string[]> {
      const available = await listAvailableFreeModels(prisma);
      const ids = [startChannel.model.id, ...available.map((channel) => channel.model.id)];
      return [...new Set(ids)];
    },

    async resolve(channelId: string): Promise<ModelRouteResult> {
      const cached = cache.get(channelId);
      if (cached) return cached;

      const fetched = await getFreeModelChannel(channelId);
      // 枚举与使用之间条目被下架 / 用尽：按「这条通道不在了」报，让 failover 换下一条（不在同一堵墙上试三次）
      if (!fetched) throw new UpstreamRequestError(buildChannelUnavailableError());
      cache.set(channelId, fetched);
      return fetched;
    },
  };
}

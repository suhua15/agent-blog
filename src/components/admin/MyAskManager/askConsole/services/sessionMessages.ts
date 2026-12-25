'use client';

import { projectionToMessageItems, type SessionTimelinePayload } from '@/components/ask/utils/sessionTimeline';
import type { AskMessageItem } from '@/components/ask/conversation/types';
import { formatRelativeTime } from '../utils';

/** 服务端 `GET /api/ask/sessions/:id` 返回的会话体（只声明调用方真正读到的字段，其余忽略） */
export interface RawSessionDetail extends Partial<SessionTimelinePayload> {
  mode?: 'free' | 'own' | 'mixed';
  totalTokens?: number;
  title?: string;
  quote?: string;
  heading?: string;
  articleTitle?: string;
  articleSlug?: string;
}

export interface SessionMessagesWithSteps {
  detail: RawSessionDetail;
  messages: AskMessageItem[];
}

/**
 * 拉取一个会话的**消息与轨迹**（一次请求）
 *
 * 【为什么只发一个请求】消息与轨迹是同一次会话快照的两面，详情端点已把投影
 *（轮 / 提示 / 步）一并交付 —— 从前并发发的那个 `/steps` 每次都要把同一份事件日志
 * 再读一遍、再投影一遍，只为取走其中一部分。
 *
 * 【为什么映射在本文件之外】三个界面消费方（前台对话、历史问答展开、后台控制台）的
 * 映射规则必须同一份：`@/components/ask/utils/sessionTimeline` 的 `projectionToMessageItems`。
 * 各写一遍就会漂移成「前台有工具块、后台没有」—— 那正是 2026-09-17 用户实际发现的 bug 的形状。
 */
export async function fetchSessionMessagesWithSteps(
  sessionId: string,
): Promise<SessionMessagesWithSteps | null> {
  const detailRes = await fetch(`/api/ask/sessions/${sessionId}`);
  // 详情拉不到才是致命错误（没有消息可显示）
  if (!detailRes.ok) return null;

  const detailBody = (await detailRes.json()) as { session?: RawSessionDetail };
  const detail = detailBody.session ?? {};

  return {
    detail,
    messages: projectionToMessageItems(
      {
        turns: detail.turns ?? [],
        compactions: detail.compactions ?? [],
        notices: detail.notices ?? [],
        // 轨迹缺失不是致命错误：问答照常展示，只是这一轮看不到执行过程
        steps: detail.steps ?? [],
      },
      { formatTime: formatRelativeTime },
    ),
  };
}

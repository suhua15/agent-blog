import { buildAskSystemPrompt } from '@/agent/prompt/systemPrompt';
import { composeTurnUserMessage } from '@/agent/prompt/prompt';
import { wrapTurnContextPayload } from '@/agent/prompt/turnContextEnvelope';
import { loadServerHistoryMessages } from '@/agent/session/readModels';
import { AGENT_TOOL_ENTRIES } from '@/agent/tool';
import type { LoopMessage } from '@/agent/loop/agentLoop';

/**
 * 装配用得着的**会话事实**（三件）——**不是** `AskSession` 那一行：首轮那行此刻还不存在
 * （建行在开轮事务里，装配比它早），所以三件都由调用方现给。
 */
export interface ChatAssemblySession {
  id: string;
  articleTitle: string | null;
  /** 当前文章 id：与标题一起进 system prompt 的【当前文章 id】 */
  articleId: string | null;
  /** 信封种子：**服务端铸、绝不下发**（§M8 措施 2） */
  envelopeSeed: string;
}

/** 装配结果：要发出去的字节序列 + 其中那份 system prompt 正文（同一份还要落 `system/message`） */
export interface ChatAssembly {
  messages: LoopMessage[];
  systemPrompt: string;
}

/**
 * 构造本轮起手的循环消息：system（会话级常量）+ 全部历史 + 当轮（选区块 + 提问）
 *
 * 三条纪律（沿革见 `docs/topics/划词问答agent/05-上下文与成本策略.md`）：历史**保留**工具那几行（循环靠
 * `toolCalls` 配对）；不按额度裁剪；选区块只拼当轮，历史各轮靠 `toLoopMessages` 保真回放。
 */
export async function buildChatMessages(
  session: ChatAssemblySession,
  prompt: string,
  turnPayload: string | null,
): Promise<ChatAssembly> {
  // 历史 = 事件日志的投影。当轮提问**不在其中**，靠的是**时序**（M8 起提问在开轮事务里落库，
  // 装配必须早于它）—— 反了就会多出当轮提问一次，模型收到两条同一个问题（见 `handleAskStream` 头部）。
  // 信封种子取行上那颗（首轮是刚铸的、还没落库）：在线与回放共用它，字节才对得上（§M8 措施 2）
  const history = await loadServerHistoryMessages(session.id, session.envelopeSeed);

  // system：只放**会话级常量**（当前文章标题 / id + 工具可用性段）。选区不在其中 —— 它的粒度是「轮」，
  // 混进来会让同一会话内每换一段选区就整体换一份提示词（前缀缓存全废）
  const systemPrompt = buildAskSystemPrompt({
    articleTitle: session.articleTitle ?? undefined,
    articleId: session.articleId ?? undefined,
    // 不可信信封的种子：服务端铸、跨轮稳定，客户端拿不到（老行回填的也是随机串）
    delimiterSeed: session.envelopeSeed,
    // 工具可用性段与本轮下发的 `tools` 同源：没有它，模型不知道自己能读资料（只会硬答）
    toolEntries: AGENT_TOOL_ENTRIES,
  });

  // 当轮选区块：载荷由调用方**算一次**传进来（同一个字符串还要写进事件，两处各算一遍迟早漂移）
  const messages: LoopMessage[] = [
    { role: 'system', content: systemPrompt },
    ...history,
    // 选区块在前、提问在后（提问落在围栏之外）；无选区时原样返回提问，一个字节都不加
    {
      role: 'user',
      content: composeTurnUserMessage(
        turnPayload ? wrapTurnContextPayload(turnPayload, session.envelopeSeed) : null,
        prompt,
      ),
    },
  ];

  return { messages, systemPrompt };
}

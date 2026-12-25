import type { StreamUsageAtom } from '@/agent/prompt/prompt';
import type { AgentStepEvent } from '@/agent/events/steps';
import type { TurnOutcome } from '@/agent/events/turnOutcome';

/**
 * 前端渲染用的消息项 —— **按角色可辨识的联合**
 *
 * 三类消息的字段集互不相同（选区只有提问有、轨迹与用量只有回答有）。用一个「全是可选字段」
 * 的大接口兜住时，生产者得填假默认值、消费者得自己记「哪些字段对哪种角色有意义」。
 */
interface AskMessageBase {
  /** 消息唯一 ID；客户端临时用 role_序号 占位，服务端 done frame 后替换为持久化 ID */
  id: string;
  /** 消息正文：user 为纯文本提问，assistant 为 Markdown 格式回答 */
  content: string;
  /** 消息的本地时间 HH:mm 字符串，如 "14:32"；流式发送中暂时写 "刚刚" */
  timeStr?: string;
  /**
   * 服务端写入时间（ISO 字符串）
   *
   * 保留原始值（而不只是 `timeStr`）是为了**费用重算**：官方分峰/闲时两档价，
   * 重算历史花费时必须用这条消息当时的时间，不能用「现在」。
   */
  createdAt?: string;
}

export interface AskUserMessageItem extends AskMessageBase {
  role: 'user';
  /**
   * **本轮**选区的引用原文
   *
   * 提问气泡内的引用行靠它（`AskMessageItemView`）：引用随提问一起留在历史里，
   * 因此后面换选区不会覆盖旧轮的引用 —— 而老的「会话级单条引用条」正是被覆盖掉的那种。
   */
  selectionQuote?: string | null;
  /**
   * **本轮**选区所处的小节标题（服务端定位到的那个名字）
   *
   * 引用行尾的 `§` chip 用它跳回文章对应小节 —— 这个入口属于**提问**
   *（「这一问引的是哪一段」），不再挂在回答上。
   */
  selectionHeading?: string | null;
  /** 发送态（只存在于提问侧）：缺省 = 历史消息，或本次发送早已受理并淡出 */
  send?: AskUserSendState;
}

/**
 * 提问的发送态
 *
 * ⚠️ 与「生成中」不是一回事：那个是活状态、不进数据（由视图的 `isGenerating` 表达）；
 * 这个必须进数据 —— 失败态要跨刷新存在（`localStorage` 影子），且判据是**HTTP 200 到了没有**。
 */
export interface AskUserSendState {
  /** 本次发送动作的幂等键：失败后点重试必须原样复用它（同一次动作重投同键） */
  requestId: string;
  /**
   * `sending` 已上屏、还没听到受理；`sent` 已受理；`failed` 这一轮没落库
   *
   * 成功不撤字段（只把它标成 `sent`）：撤掉字段元素就立刻卸载，「灰圈淡出」那一帧根本没机会播。
   */
  state: 'sending' | 'sent' | 'failed';
  /** 失败原因（`failed` 时才有）：内联在气泡下方 —— 触屏没有 hover，不能只靠 title */
  reason?: string;
  /**
   * 这次失败值不值得**重发同一个键**（`failed` 时才有）
   *
   * 形状非法 / 越权 / 上界那几类再点一次只会再被同样地拒 ⇒ 红叹号不做成按钮，也不留刷新影子。
   */
  retryable?: boolean;
}

export interface AskAssistantMessageItem extends AskMessageBase {
  role: 'assistant';
  /** 模型展示名（如 "qwen-plus · 阿里百炼"），通常在流式 meta frame 时写入 */
  model?: string;
  /** 用量/延迟/协议元数据；直接复用 @/agent/prompt/prompt 的 StreamUsageAtom 定义 */
  atom?: StreamUsageAtom;
  /**
   * **终局结果**；缺省 = 还没有终局（正在生成中）
   *
   * ⚠️ 这里**没有 `'generating'`**：那是活状态，由视图的 `isGenerating` 表达，不伪造进数据；
   * 投影那侧同样没有它（日志只认「开过 / 关过」）—— 同一根轴，两界取值不同。
   */
  outcome?: TurnOutcome;
  /**
   * 本轮结束原因的**细粒度**错误码（P0-10，如 `length_truncated`）
   *
   * ⚠️ 与 `outcome` 是**两根轴**，不要互相赋值：`outcome: 'aborted'` 是**用户主动点了停止**，
   * `errorCode: 'aborted'` 是**上游把生成中断了**（未必是用户）。
   */
  errorCode?: string | null;
  /**
   * 本轮的执行轨迹（模型步 / 工具步），按 `stepIndex` 混编在同一条序号轴上
   *
   * 挂在**助手消息**上而不是单独一张表：一次 run 的边界就是「一问一答」，
   * 界面上也只需要「这条回答当时做了什么」。
   *
   * ⚠️ 事件里的步骤带 `userMessageId`（指向**本轮提问**那条消息），而这里挂在回答上 ——
   * 锚点来自投影每轮的 `questionMessageId`（历史装配见 `@/components/ask/utils/sessionTimeline`）。
   */
  steps?: AgentStepEvent[];
  /**
   * live 期间的一句话状态（如「上游暂时没响应，正在重试（第 2 次尝试）…」）
   *
   * 只解释**沉默**：下一个增量或收尾帧到来即清空；落库里没有它（重试原因在 `llm/retry` 事件）。
   */
  streamStatus?: string | null;
}

export interface AskSystemMessageItem extends AskMessageBase {
  /**
   * 系统提示（非模型输出，如免费额度不足）
   *
   * 不带 `outcome` / `errorCode`：视图对 system 行本来就不显示任何徽标 ——
   * 放在这里就是又一个「字段在类型上必须有、实际毫无意义」。
   */
  role: 'system';
}

export type AskMessageItem = AskUserMessageItem | AskAssistantMessageItem | AskSystemMessageItem;

/**
 * 免费额度状态（服务端 /api/ask/quota 返回的前端映射）
 * - 免费用户有固定 token 配额，超限后暂时无法继续提问
 */
export interface QuotaState {
  /** 周期内总额度（默认 10000 token） */
  limitTokens: number;
  /** 已消耗 token 数 */
  usedTokens: number;
  /** 剩余可用 token 数 */
  remainingTokens: number;
  /** 是否已耗尽（remainingTokens <= 0 时为 true） */
  isExhausted: boolean;
  /** 会话预算（`contextTokensPerSession`）：上下文圆环的分母 —— 不是模型窗口 */
  sessionBudgetTokens: number;
  /** 系统提示词的真值（服务端按**装配时同一个函数**算好下发，含「当前文章」标题） */
  systemPromptTokens: number;
  /** 工具声明桶（服务端下发；免费路径今天恒 0） */
  toolTokens: number;
  /** 当轮选区信封的固定开销（服务端用同一个封装函数量好下发） */
  turnEnvelopeTokens: number;
  /** 历史那一段的 token 基线（服务端按**模型视图**算：压缩后界面仍显示全部轮，只有模型视图变短） */
  conversationBaselineTokens: number;
  /** 当前身份是不是游客（未登录按来源 IP 分配）；游客不展示「我的问答」入口 */
  isGuest: boolean;
  /** 游客展示名（如「游客xiakde」）；登录用户与身份未定时为 null */
  guestName: string | null;
}

/** AskConversation 组件的 Props */
/** 弹窗层对对话层的命令面（React 19 的 `ref` 当普通 prop）：ESC 要能「先问在不在生成，再叫它停」 */
export interface AskConversationHandle {
  /** 这一轮是否还在生成（决定 ESC 是「停止」还是「关闭弹窗」） */
  isGenerating: () => boolean;
  /** 等同点「停止」：中断在途请求，并把生成态落回 */
  stop: () => void;
}

export interface AskConversationProps {
  /** 用户划词选中的原文片段，作为回答的锚点 */
  quote?: string;
  /** 文章 slug：只在没有身份（取不到 IP 且未登录）时给登录引导拼回跳地址 */
  articleSlug?: string;
  /** quote 所在的文章小节标题，用于回答引用时标注出处（如 "2.1 架构设计"） */
  heading?: string;
  /**
   * 当前文章**主键**：**首轮**建会话行时传给服务端做关联（列表与检索读那三列；续聊不读它）。
   * ⚠️ 收 id 不收 slug —— slug 是对外的页面地址（唯一但**可变**），只在 URL 里用。
   */
  articleId?: string;
  /** 点击回答中的章节定位 chip 时触发，参数为 heading 字符串，外层负责页面内锚定跳转 */
  onNavigateHeading?: (heading: string) => void;
  /**
   * 本轮选区已被提问消费（发送时回调一次）
   *
   * 选区是一次性的：`handleSend` 把它挂上那条提问（气泡里的引用行 + 请求体）之后，
   * 外层就该清空「当前选区」—— 否则输入框上方的待发选区会一直留着，
   * 让人以为下一问还会引用同一段。
   */
  onSelectionConsumed?: () => void;
  /**
   * 本组件当前是否可见（外层用 CSS 隐藏而非卸载时会传 false）。
   * 隐藏期间流式内容仍在增长，切回可见时需要重新滚到底部。
   */
  isActive?: boolean;
  /**
   * 会话 ID（受控，全链路唯一名字）。
   * - 传值：一条**已存在**的会话（从「历史问答」点回来），直接装载它的历史
   * - 不传（undefined）：本次对话尚未开始，首次发送时由 `useAskSession` **铸一个 UUID**（M8 起身份由客户端先有）
   */
  sessionId?: string;
  /** 铸好会话身份后的回调，把新会话 ID 回传给外层（如 AskDialog 需要记录）。
   *  必传：会话 ID 的唯一来源是外层；`useAskSession` 内部只保存「自铸标记」，不保存 ID 本体。 */
  onSessionCreated: (createdSessionId: string) => void;
  /**
   * 本次弹窗是不是「**从历史里挑一条会话**」打开的（划词新开恒为 false）
   *
   * 只有它为真才认领刷新影子：划词打开必须是干净的白板。认领还要影子属于**当前这条**会话、且那一轮
   * **不在投影里**（在 ⇒ 它其实落了库，影子只是「响应丢了」那一型，重复挂会叠出两条一样的提问）。
   */
  restorePendingSend?: boolean;
}

/**
 * 【已删除】`RawSessionMessage`（服务端的「消息行」形状）
 *
 * 详情端点现在直接下发事件日志的投影（轮 / 提示 / 步），客户端映射只有一份：
 * `@/components/ask/utils/sessionTimeline` 的 `projectionToMessageItems`。
 * 中间那层行形状与为它写的两份 `mapSessionMessage` 已随 2026-09-26 的收口删除。
 */

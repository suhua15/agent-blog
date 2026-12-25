import type { LoopMessage } from '@/agent/loop/agentLoop';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import type { TurnReservation } from '@/agent/quota/quota';
import type { TurnFrame } from '@/agent/stream/frames';
import type { WallClockBudgets } from '@/agent/upstream/requestWallClock';

/** Next.js App Router 的 route context（params 是 Promise） */
export interface RouteContext {
  params: Promise<{ id: string }>;
}

/** 会话鉴权校验后返回的最小字段集（供后续步骤使用） */
export interface SessionAuthResult {
  id: string;
  userId: string;
  /** 文章标题：进 system prompt（它是**会话级常量**，一个会话内逐字节不变） */
  articleTitle: string | null;
  mode: string;
  /**
   * 不可信信封的种子（§M8 措施 2）：**服务端铸、绝不下发** —— 投影、额度接口、错误文案、日志都不许带它。
   * 装配时 system prompt 段与各轮选区段共用它，历史回放的字节才与当初发出的一致。
   */
  envelopeSeed: string;
  /** 会话钉住的通道（`AskFreeModel.id`；null = 正常路由）：只读判定用它优先路由，收尾按实际情况改写 */
  pinnedModelId: string | null;
  /** 本轮锚定的文章（控制台会话为 null）：读「本页小节」的工具要它才知道读哪一篇 */
  articleId: string | null;
  articleSlug: string | null;
}

/**
 * 本轮选区（解析并按上界截断后的形态）—— **全部由客户端给**
 *
 * 章节名来自划词浮钮（渲染后 DOM 的口径），服务端**不读正文复核**（2026-10-11 删除）：
 * 名字错了要在浮钮那边改；服务端替它兜底等于两处口径互相猜。
 */
export interface TurnSelectionInput {
  quote: string | null;
  heading: string | null;
}

/** 模型路由结果（只读判定的产物）：额度三件套**不在这里** —— 它们由开轮事务带回（§M8 措施 1） */
export interface ModelRouteResult {
  model: {
    id: string;
    apiModel: string;
    provider: string;
    displayName: string;
  };
  apiKey: string;
  baseUrl: string;
}

/** 帧出口：逐帧推给客户端 + 关流 —— 驱动与循环都不直接碰 Web Streams（探针才好注入替代品） */
export interface TurnIo {
  sendFrame: (frame: TurnFrame) => void;
  closeStream: () => void;
}

/** createServerTurnStream 的入参：开轮之后的全部已知信息（含服务端循环要的工具上下文与会话钉住） */
export interface CreateServerTurnStreamParams {
  sessionId: string;
  userId: string;
  /** 本轮轮号（开轮批分配后透传）；**不许在这里重数** —— 会和开轮批写的轮号对不上 */
  turn: number;
  /** 开轮时定下的通道（钉住的优先）：failover 从它起步，`meta` 帧也用它 */
  channel: ModelRouteResult;
  /** 会话行上钉住的通道 id（null = 没钉过）：收尾时与实际服务那条比对，不同就静默改写（§11.5） */
  pinnedModelId: string | null;
  /** 起手消息（system + 全部历史 + 当轮）—— 循环会往里追加 assistant / tool 消息 */
  messages: LoopMessage[];
  /** 不可信信封的种子（服务端铸、跨轮稳定）：压缩重建上下文时按同一颗现封 */
  envelopeSeed: string;
  /** 手动 `/compact`：不跑循环，直接把「当前轮之前」压成一条纪要并回一句结果 */
  manualCompact?: boolean;
  /** 本轮选区（`read_article_section` 省略 heading 时当缺省；无选区回「文首」） */
  selection: { heading: string | null; quote: string | null };
  /** 本轮是哪一篇文章（控制台会话为 null）—— 读「本页小节」必须先知道读哪一篇 */
  article: { articleId: string | null };
  /** 当前文章标题（会话级常量；控制台会话为 null）—— 摘要 transcript 靠它区分「同一篇的小节」与「换了文章」 */
  articleTitle: string | null;
  /** 本请求的配置（进门读一次的那份 —— 循环里不再读库） */
  config: FreeBudgetConfig;
  /** 本轮所属周期键（**请求发起时刻**算出的那一份，全程同值）：每步结算与收尾都落在这一行 */
  period: string;
  /** 游客的本轮日键（东八区 'YYYY-MM-DD'）：结算时把实收累加进全站日预算；登录用户 / 未传为 null */
  guestDayKey?: string | null;
  /**
   * **兜底计费用**的输入 token 数 = 装配态输入的典型值投影（`estimateInputTypicalTokens(messages)`）。
   * 装配时算好透传，循环里不许重算（两个快照会漂）；上游没给权威 usage 的那一步用它记输入。
   */
  fallbackInputTokens: number;
  /** 本轮准入时的额度预扣凭据（收尾按 id 结清） */
  reservation: TurnReservation;
  /**
   * 会话闸的持有令牌（抢闸的返回值）：收尾按值放闸。
   * 必须由本轮的抢闸者透传 —— 收尾另外铸一个值就清不掉（条件写要求持有者还是自己）。
   */
  sessionTurnToken: string;
  /** 客户端断开信号（Next.js request.signal） */
  requestSignal: AbortSignal;
  /**
   * 墙钟三档的**注入点**（缺省取 `DEFAULT_WALL_CLOCK_BUDGETS`）：生产**不传**，
   * 探针靠它把三档压到毫秒级 —— 60 秒等不起，而那条路径只在到点那一刻才走到。
   */
  wallClock?: Partial<WallClockBudgets>;
}

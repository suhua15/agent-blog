import { PrismaClient } from "@/generated/prisma/client";

/**
 * Prisma 单例：防止 dev 热重载时创建多个连接实例
 * 供 P2（认证）、P4（内容）等阶段使用
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

/**
 * 把库切成 WAL：**持久化**设置（写进 db 文件头），跑一次即可 —— 正因为它持久化，池化下「每条连接都要设」
 * 的问题在它这里不存在。收益：读者不再被写者提交挡住，每次提交从「建 journal + 多次 fsync + 删 journal」
 * 压到「追加 WAL + 一次 fsync」⇒ 全库写锁持有时间变短。见 `部署与运维/index.md` §3.2。
 */
async function enableWriteAheadLog() {
  try {
    // ⚠️ 必须走 `$queryRawUnsafe`：PRAGMA 会回一行结果，用 `$executeRawUnsafe` 会抛 P2010
    //（部署文档 §3.3 那段照抄会直接让应用起不来）
    const rows = await prisma.$queryRawUnsafe<Array<{ journal_mode: string }>>("PRAGMA journal_mode = WAL;");
    console.log("[Prisma] journal_mode =", rows[0]?.journal_mode);
  } catch (error) {
    // 库被别的连接占着时这一步会失败（需要独占的一瞬）：不阻塞启动，下次启动再来
    console.warn("[Prisma] 开启 WAL 失败，本次仍按原日志模式运行：", error);
  }
}

// 不 await：它只是「让后续写更便宜」的优化，启动不值得为它阻塞，失败也只 warn（见上）
void enableWriteAheadLog();

/**
 * 探测免费模型池当前配置与实际服务模型：发一次最小请求，打印响应里的 model 字段。
 * 用法：pnpm exec tsx eval/rag/probe-model.ts
 */
import 'dotenv/config';
import { PrismaClient } from '@/generated/prisma/client';
import { openModelKey } from '@/agent/models/apiKey';

async function main(): Promise<void> {
  const store = new PrismaClient();

  try {
    const row = await store.askFreeModel.findFirst({ where: { enabled: true } });
    if (row === null) throw new Error('没有启用的模型');
    if (row.apiKeyEnc === null) throw new Error('模型没有 Key');

    const baseUrl = row.baseUrl ?? 'https://api.deepseek.com/';
    console.log(`配置：${row.displayName} / ${row.apiModel} @ ${baseUrl}`);

    const apiKey = openModelKey(row.apiKeyEnc);
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: row.apiModel,
        messages: [{ role: 'user', content: '回复"ok"' }],
        max_tokens: 16,
      }),
    });

    const payload = (await response.json()) as { model?: string; error?: unknown };
    console.log(`HTTP ${response.status}`);
    console.log(`响应 model：${payload.model ?? '(缺失)'}`);
    if (payload.error !== undefined) console.log('错误：', payload.error);
  } finally {
    await store.$disconnect();
  }
}

void main();

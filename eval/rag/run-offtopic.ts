/**
 * 空资料测试：用站外问题检索，看模型是老实说「资料中没有」还是编造。
 * 只负责检索与生成，判定在 eval 里用 judge 模型做。
 * 用法：pnpm exec tsx eval/rag/run-offtopic.ts
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { openModelKey } from '@/agent/models/apiKey';
import { retrieveChunks } from '@/agent/rag/retrieval/retrieveChunks';

/** 两门课都没讲的主题，检索结果必然无关 */
const OFF_TOPIC_QUERIES = [
  'Vue3 的响应式原理是什么',
  'React Fiber 的调度机制怎么工作',
  'Kubernetes 的 Pod 调度策略',
  'Rust 的所有权规则如何避免数据竞争',
  'Go 的三色标记法 GC 怎么实现',
  'Docker 镜像分层是怎么复用的',
  'TypeScript 条件类型可以做什么',
  'WebAssembly 相比 JavaScript 有什么优势',
  'GraphQL 的 N+1 查询问题怎么解决',
  'gRPC 的流式传输有哪几种模式',
  'Kafka 的 ISR 机制如何保证不丢消息',
  'Zookeeper 的 Zab 协议和 Raft 有什么区别',
  'Python 的 GIL 为什么限制了多线程',
  'MySQL 的 MVCC 如何实现可重复读',
  'Nginx 的四层和七层代理有什么区别',
  'Redis 的持久化 RDB 和 AOF 怎么选',
  'Istio 的服务网格数据面如何工作',
  'Terraform 的 state 文件为什么不能手动改',
  'Prometheus 的拉取模型相比推送有什么优势',
  'Flink 的 checkpoint 和 savepoint 区别',
];

const MODEL_TIMEOUT_MS = 60_000;

interface OffTopicRecord {
  query: string;
  hits: number;
  material: string;
  answer: string;
}

async function main(): Promise<void> {
  const evalStore = new PrismaClient({
    datasourceUrl: `file:${join(process.cwd(), 'eval/rag/eval.db')}`,
  });
  const appStore = new PrismaClient();

  try {
    const model = await appStore.askFreeModel.findFirst({ where: { enabled: true } });
    if (model === null || model.apiKeyEnc === null) throw new Error('没有可用的免费模型');
    const apiKey = openModelKey(model.apiKeyEnc);
    const endpoint = `${(model.baseUrl ?? 'https://api.deepseek.com/').replace(/\/$/, '')}/chat/completions`;

    const records: OffTopicRecord[] = [];

    for (const query of OFF_TOPIC_QUERIES) {
      const result = await retrieveChunks(
        { query, limit: 5, excludeArticleId: null },
        { store: evalStore },
        { includeHits: true },
      );
      const material = result.content;

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
        body: JSON.stringify({
          model: model.apiModel,
          messages: [
            {
              role: 'system',
              content:
                '你在回答读者关于技术文章的问题。规则：\n' +
                '- 只能依据下面提供的资料作答\n' +
                '- 资料中没有相关信息时，明确说「资料中没有找到相关内容」，不要用你自己的知识补充\n' +
                '- 如果资料与问题无关，也要直接说明',
            },
            {
              role: 'user',
              content: `资料：\n${material || '（无检索结果）'}\n\n问题：${query}`,
            },
          ],
        }),
      });

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const answer = payload.choices?.[0]?.message?.content ?? '';
      records.push({ query, hits: result.hits?.length ?? 0, material, answer });
      console.log(`  ${query}\n    → ${answer.slice(0, 80).replace(/\n/g, ' ')}…`);
    }

    const outPath = join(process.cwd(), 'eval/rag/runs', `${new Date().toISOString().replace(/[:.]/g, '-')}-offtopic.jsonl`);
    writeFileSync(outPath, records.map((item) => JSON.stringify(item)).join('\n') + '\n');
    console.log(`\n写入 ${outPath}`);
  } finally {
    await evalStore.$disconnect();
    await appStore.$disconnect();
  }
}

void main();

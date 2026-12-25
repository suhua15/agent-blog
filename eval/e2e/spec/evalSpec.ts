/**
 * 冻结的评测契约：主指标、护栏、judge 版本与基线比较规则。
 * 改 judge、分段、指标或用例后必须升 version；旧分不得与新分混比。
 */
export const evalSpec = {
  version: '2026-11-15',
  status: 'frozen',
  description: '方案 B：事实段为主指标，整篇为护栏；改变 judge、分段规则或指标必须升版本，旧分不得与新分混比。',

  // sectioned 只判事实段，whole 判整篇；两把尺子不能混用。
  judge: {
    sectioned: {
      promptHash: '3477001188aefc3bccfb53e99f9750970db61aaf646ce0325fa32b144fc5b5af',
      input: 'groundedAnswer',
      note: '只判「## 原文依据」段；推测段不参与 grounded',
    },
    whole: {
      promptHash: '133516ef9b9071e3a4e06e05cc26a0f184ec5de16559479537804ced962d43eb',
      input: 'answer',
      note: '判整篇回答；用作护栏与诊断，不单独作为主指标',
    },
  },

  // factGrounded 是主指标，wholeAnswerGrounded 是护栏，其余是辅助指标。
  metrics: {
    factGrounded: {
      mode: 'sectioned',
      role: 'primary',
      pass: 'answerPass=1 且 grounded=1（D 类 grounded=null）',
    },
    wholeAnswerGrounded: {
      mode: 'whole',
      role: 'guardrail',
      pass: 'answerPass=1 且 grounded=1（D 类 grounded=null）',
    },
    answerPass: {
      scope: 'whole',
      role: 'auxiliary',
      pass: '覆盖 expected.requiredPoints，且没有与 toolResults 直接矛盾',
    },
    structurePass: {
      required: true,
      rule: '回答同时出现「## 原文依据」与「## 推测与延伸」',
    },
    inferenceLabeled: {
      required: true,
      rule: '推测段为空写「（无）」；非空时以「以下为推测，原文未说明：」开头',
    },
  },

  // 2026-11-14 方案 A 三次测试多数票；这是候选值，不是正式基线。
  baseline: {
    source: '2026-11-14 ADR-004 方案 A 三次测试多数票',
    factGrounded: {
      A: '12/12',
      B: '12/12',
      C: '10/10',
      D: '10/10',
    },
    wholeAnswerGrounded: {
      A: '1/12',
      B: '3/12',
      C: '3/10',
      D: '10/10',
    },
    previousWholeAnswerGrounded: {
      A: '3/12',
      B: '6/12',
      C: '2/10',
      D: '10/10',
      source: '2026-11-13 方案 A 前 run，用冻结 whole judge 重判',
    },
    answerPass: {
      A: '12/12',
      B: '11/12',
      C: '10/10',
      D: '10/10',
      source: '同一批三次测试多数票',
    },
  },

  // 主指标高但整篇护栏低时，只能算“分段展示有效”，不能算正式基线。
  guardrail: {
    rule: 'wholeAnswerGrounded 每个类不得比上一基线低超过 1 条',
    reference: 'baseline.previousWholeAnswerGrounded',
    currentResult: {
      A: '1/12 vs 3/12，低 2 条，失败',
      B: '3/12 vs 6/12，低 3 条，失败',
      C: '3/10 vs 2/10，高 1 条，通过',
      D: '10/10 vs 10/10，持平，通过',
    },
    verdict: '方案 A 候选基线未通过 B 的整篇护栏，不能作为正式基线',
  },

  // 2026-11-15 按固定 run 完成 factGrounded 校准；whole 未校准，仅作诊断。
  m5: {
    status: 'fact-calibrated',
    run: 'eval/e2e/results/runs/20261114-184036-e2e.jsonl',
    labelsRequired: ['factGrounded'],
    diagnosticLabels: ['wholeAnswerGrounded'],
    factGroundedConsistency: '14/15',
    answerPassConsistency: '20/20',
    judgeDivergence: ['m3-c-008'],
    note: '20 条人工确认；m3-c-008 人工 0，judge 复跑在 0/1 间翻转，保留为已知分歧；14/15 仍 ≥80%；wholeAnswerGrounded 只诊断。',
  },

  // 2026-11-15 按当前题集完成 fresh M6；whole 未重跑，只保留诊断。
  m6: {
    status: 'completed',
    runs: [
      'eval/e2e/results/runs/20261115-213501-e2e.jsonl',
      'eval/e2e/results/runs/20261115-214308-e2e.jsonl',
      'eval/e2e/results/runs/20261115-215150-e2e.jsonl',
    ],
    caseSetHash: 'bcfe37a53678adfc0931a560d2036bd3945de3ab428bba7a5403049c7f132efc',
    corpusHash: '2b97e2ae1280915e5c55ba95b40fe231070ebfd6aae10d93f2094d20c04ed07f',
    promptHash: 'a01d0276e723c9c776a4a3c4355a0fd7afd32999fce2cd68b72ce8fc599ed402',
    factGroundedMajority: { A: 12, B: 12, C: 10, D: 10 },
    semanticDisputes: ['m3-b-007', 'm3-c-003'],
    wholeDiagnostic: 'not-run',
    note: '规则多数票 52/52；factGrounded 多数票 A/B/C/D 全过；wholeAnswerGrounded 本轮未重跑。',
  },

  comparison: {
    rule: '只有 EvalSpec version、judgePromptHash、caseSetHash、corpusHash、promptHash 全部一致才允许比较',
    versionBumpOn: ['改 judge 提示词', '改分段规则', '改主指标或护栏阈值', '改用例集或语料'],
  },
} as const;

/** EvalSpec 的 JSON 兼容类型；用于读取配置或校验外部数据。 */
export type EvalSpec = typeof evalSpec;

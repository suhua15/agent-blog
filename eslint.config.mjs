import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import commentLineLimit from "./scripts/eslint-rules/comment-line-limit.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // 两处层边界/提示词护栏已删（2026-10-14）：它们的 glob 与路径全是迁移前的 `@/lib/agent/**`，
  // 早已静默失效（块 1 的 `src/lib/agent/common/**` 连一个文件都匹配不到）。
  // 现在由 `scripts/check-client-bundle-deps.mjs` 把守：它算**依赖闭包**，拦得住
  // 「客户端 → 共享模块 → 服务端模块」这条间接链；`no-restricted-imports` 只看单条边，拦不住。
  {
    files: ["src/**/*.{ts,tsx}", "scripts/**/*.{ts,mts,mjs}"],
    plugins: { local: { rules: { "comment-line-limit": commentLineLimit } } },
    rules: { "local/comment-line-limit": ["error", { docblockMax: 3, inlineMax: 1 }] },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;

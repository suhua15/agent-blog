/**
 * 工具层的唯一出口：四个工具条目 + 注册表 / 执行闸门 / 类型。
 *
 * 顶层 = `index.ts`（出口）+ `registry.ts`（条目表 / 闸门）+ 一个文件一个工具；跨工具件在 `shared/`。
 * 客户端只要零依赖字面量时直接 import `./shared/contract` —— 这个出口会把工具实现一起带进依赖图。
 */

export {
  AGENT_TOOL_DECLARATIONS,
  AGENT_TOOL_ENTRIES,
  buildToolAvailabilityPrompt,
  executeToolCall,
} from './registry';
export type {
  AgentToolEntry,
  PreparedToolCall,
  ToolCallDeps,
  ToolExecution,
} from './registry';

export { readCurrentArticleSectionDeclaration, readCurrentArticleSectionToolEntry } from './readCurrentArticleSection';
export { listArticleSectionsDeclaration, listArticleSectionsToolEntry } from './listArticleSections';
export { readOtherArticleSectionDeclaration, readOtherArticleSectionToolEntry } from './readOtherArticleSection';
export { searchArticleSnippetsDeclaration, searchArticleSnippetsToolEntry } from './searchArticleSnippets';

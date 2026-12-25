// 折叠块装配：解析、序列化、三个节点、视图、输入入口
export { detailsRemarkPlugin } from './detailsRemark';
export { convertMarkdownTree } from './detailsMarkdownTree';
export { detailsStringifyHandler } from './detailsStringify';
export type { DetailsStringifyState } from './detailsStringify';
export { detailsSchema, detailsSummarySchema, detailsContentSchema } from './detailsSchema';
export { detailsView } from './detailsView';
export { detailsInputRule, insertDetailsCommand } from './detailsCommand';
export { insertDetailsBlock } from './insertDetailsBlock';
export { detailsKeymap } from './detailsKeymap';
export { handleDetailsKeyDown } from './handleDetailsKeyDown';

/**
 * `@types/node@20` 还没有 `node:sqlite` 的类型声明（该模块随 Node 22 加入）。
 * 这里只声明 e2e 用到的那一小块；把 @types/node 升到 22 之后删掉本文件。
 */
declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean });
    prepare(sql: string): { all(): unknown[] };
    close(): void;
  }
}

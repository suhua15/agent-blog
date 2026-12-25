/** 项目卡片跳转链接：空串=不跳转，或 http(s) 绝对地址、站内 / 路径（排除 // 协议相对地址） */
export function isValidProjectUrl(url: string): boolean {
  if (url === '') return true;
  if (/^https?:\/\//i.test(url)) return true;
  return url.startsWith('/') && !url.startsWith('//');
}

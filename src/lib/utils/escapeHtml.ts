/** HTML 转义：评论等用户输入一律在渲染边界转义，禁止富文本（设计 §6.3） */
export function escapeHtml(value: string): string {
  return String(value).replace(
    /[&<>"']/g,
    (ch) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[ch] as string,
  );
}

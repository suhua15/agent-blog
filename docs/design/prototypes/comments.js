/* ============================================================
 * comments.js — 评论数据层（localStorage 模拟后端）
 * 依赖 auth.js（发表评论需要登录会话）。
 * 状态：pub=已通过 / pending=待审核 / denied=已拒绝
 * ============================================================ */
(function () {
  'use strict';
  var KEY = 'suhua.comments';

  function fmt(offset) {
    var d = offset ? new Date(Date.now() - offset) : new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function seed() {
    try {
      if (!localStorage.getItem(KEY)) {
        localStorage.setItem(KEY, JSON.stringify([
          { id: 'c1', post: 'rust-rewrite', name: '张三疯', email: 'zhangsanfeng@example.com', text: '「写得太好了！尤其最后一句『快是结果，不是目的』，受教。」', date: fmt(26 * 3600e3), status: 'pub' },
          { id: 'c2', post: 'rust-rewrite', name: 'luna-dev', email: 'luna@example.com', text: '想请教一下部署部分：单二进制方案，TLS 证书和自动续期是怎么处理的？', date: fmt(30 * 3600e3), status: 'pub' },
          { id: 'c3', post: 'rust-rewrite', name: '老白', email: 'laobai@example.com', text: 'LSM-Tree 那篇的图示配得太好了，期待后续的 Compaction 专题。', date: fmt(2 * 3600e3), status: 'pending' },
          { id: 'c4', post: 'rust-rewrite', name: 'peach', email: 'peach@example.com', text: '能不能单独写一篇讲讲构建缓存的设计？目前对这个最感兴趣。', date: fmt(3600e3), status: 'pending' },
          { id: 'c5', post: 'rust-rewrite', name: 'spam_bot_88', email: 'spam@example.com', text: '广告位招租，价格美丽，V 我 50 详谈 :)', date: fmt(36 * 3600e3), status: 'denied' },
          { id: 'c6', post: 'rust-rewrite', name: 'somedev', email: 'somedev@example.com', text: '学习了，已 star，期待更多系统向的文章。', date: fmt(40 * 3600e3), status: 'pub' },
          { id: 'c7', post: 'kvstore', name: '张三疯', email: 'zhangsanfeng@example.com', text: '正好在选嵌入式存储，kvstore 的批量写入数据很能打，赞。', date: fmt(5 * 24 * 3600e3), status: 'pub' }
        ]));
      }
    } catch (e) { /* ignore */ }
  }

  function all() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
  function save(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) {} }

  window.comments = {
    /* 读取：postId 为空返回全部，否则返回该文章评论（按时间倒序） */
    list: function (postId) {
      var list = all();
      if (postId) list = list.filter(function (c) { return c.post === postId; });
      return list.sort(function (a, b) { return b.date < a.date ? -1 : 1; });
    },
    /* 发表：需登录；新评论进入待审核 */
    add: function (postId, text) {
      var s = auth.getSession();
      if (!s) return { ok: false, msg: '请先登录后再评论' };
      text = (text || '').trim();
      if (!text) return { ok: false, msg: '评论内容不能为空' };
      if (text.length > 500) return { ok: false, msg: '评论过长（限 500 字）' };
      var c = { id: 'c' + Date.now(), post: postId, name: s.name, email: s.email, text: text, date: fmt(), status: 'pending' };
      save(all().concat(c));
      return { ok: true, comment: c };
    },
    /* 审核：pub / pending / denied */
    setStatus: function (id, status) {
      var list = all();
      for (var i = 0; i < list.length; i++) { if (list[i].id === id) { list[i].status = status; break; } }
      save(list);
    },
    /* 删除 */
    remove: function (id) {
      save(all().filter(function (c) { return c.id !== id; }));
    }
  };

  seed();
})();

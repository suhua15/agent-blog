'use client';
// /articles/[slug] 讨论区：评论列表 + 登录态表单/登录引导
// 登录态来自 <SessionProvider>（服务端会话注入，见 src/components/layout/SessionProvider.tsx）；
// 发表 POST /api/comments（P3 真实认证）
import { ArrowRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { cn } from '@/lib/utils/classNames'
import { escapeHtml } from '@/lib/utils/escapeHtml';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import Spinner from '@/components/ui/Spinner';
import styles from './ArticlesDetail.module.css';

interface CommentItem {
  id: string;
  userName: string;
  content: string;
  status: string;
  date: string;
}

function avatar(name: string) {
  return (name || '?').trim().charAt(0).toUpperCase();
}

export default function ArticleComments({ articleId, slug }: { articleId: string; slug: string }) {
  // 登录态来自服务端注入的上下文：无请求、无「加载中」中间态，首帧即确定
  const currentUser = useCurrentUser();
  const router = useRouter();
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [text, setText] = useState('');
  const [tip, setTip] = useState<{ kind: 'ok' | 'err' | ''; msg: string }>({ kind: '', msg: '' });
  const [globalEnabled, setGlobalEnabled] = useState<boolean>(true);
  const [allowNew, setAllowNew] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/comments?articleId=${encodeURIComponent(articleId)}`);
        const headerGlobalEnabled = res.headers.get('X-Comments-Global-Enabled');
        const headerAllowNew = res.headers.get('X-Comments-Allow-New');

        if (headerGlobalEnabled !== null) {
          setGlobalEnabled(headerGlobalEnabled !== 'false');
        }
        if (headerAllowNew !== null) {
          setAllowNew(headerAllowNew !== 'false');
        }

        if (res.ok) {
          const data = (await res.json()) as CommentItem[];
          if (Array.isArray(data)) setComments(data);
        }
      } catch {
        /* ignore */
      }
    })();
  }, [articleId]);

  async function submit() {
    if (!allowNew || submitting) {
      if (!allowNew) setTip({ kind: 'err', msg: '当前文章已关闭新评论发表' });
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      setTip({ kind: 'err', msg: '写点内容再发表吧' });
      return;
    }
    if (trimmed.length > 500) {
      setTip({ kind: 'err', msg: '评论过长（限 500 字）' });
      return;
    }
    setTip({ kind: '', msg: '' });
    setSubmitting(true);
    try {
      const res = await fetch('/api/comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ articleId, content: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        msg?: string;
        comment?: CommentItem;
      };
      if (res.status === 401) {
        setTip({ kind: 'err', msg: data.msg || '登录已失效，请重新登录' });
        // 会话已失效：让服务端重渲染，SessionProvider 会把 null 喂回来 → 自动切到登录引导。
        // Provider 故意不持 state，正是为了让这种「服务端才知道的失效」有一个刷新回来的通道。
        router.refresh();
        return;
      }
      if (data.ok && data.comment) {
        setComments((prev) => [data.comment as CommentItem, ...prev]);
        setText('');
        setTip({ kind: 'ok', msg: '✔ 已提交，待审核通过后展示' });
      } else {
        setTip({ kind: 'err', msg: data.msg || '评论提交失败' });
      }
    } catch {
      setTip({ kind: 'err', msg: '网络异常，请稍后再试' });
    } finally {
      setSubmitting(false);
    }
  }

  // 若全站评论总开关关闭，则不展示讨论区，亦不展示任何现有评论
  if (!globalEnabled) {
    return null;
  }

  const pubCount = comments.filter((c) => c.status === 'pub').length;

  return (
    <section className={styles.discuss} id="discuss">
      <div className={styles.discussHead}>
        <span className={styles.discussHash}>#</span>
        <h2 className={styles.discussTitle}>讨论</h2>
        <span className={styles.discussCount}>{pubCount} 条</span>
      </div>

      <div className={styles.authZone}>
        {!allowNew ? (
          <div className={styles.loginCta}>
            <span>当前文章已关闭新评论发表</span>
          </div>
        ) : currentUser ? (
          <div className={styles.commentForm}>
            <div className={styles.commentWho}>
              以 <b>{escapeHtml(currentUser.name)}</b> 的身份评论 · 新评论需审核后展示
            </div>
            <textarea
              className={styles.commentTextarea}
              placeholder="写下你的想法…"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className={styles.commentBar}>
              <span
                className={cn(
                  styles.commentTip,
                  tip.kind === 'ok' && styles.commentTipOk,
                  tip.kind === 'err' && styles.commentTipErr
                )}
              >
                {tip.msg}
              </span>
              <button className={styles.commentSend} onClick={submit} disabled={submitting}>
                {submitting ? (
                  <>
                    <Spinner size={13} /> 发表中
                  </>
                ) : (
                  '发表评论'
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className={styles.loginCta}>
            <span>登录后即可参与讨论</span>
            <Link className={styles.loginButton} href={`/login?next=${encodeURIComponent(`/articles/${slug}`)}`}>
              登录 <ArrowRight size={14} strokeWidth={2} />
            </Link>
          </div>
        )}
      </div>

      {comments.length === 0 ? (
        <div className={styles.commentEmpty}>还没有评论，来抢沙发。</div>
      ) : (
        comments.map((c) => (
          <div className={styles.commentItem} key={c.id}>
            <div className={styles.commentAvatar}>{avatar(c.userName)}</div>
            <div className={styles.commentMid}>
              <div className={styles.commentMeta}>
                <b>{escapeHtml(c.userName)}</b>
                <span>{c.date}</span>
                {c.status === 'pending' && (
                  <span className={cn(styles.commentPill, styles.commentPillPending)}>待审核</span>
                )}
              </div>
              <div className={styles.commentText}>{escapeHtml(c.content)}</div>
            </div>
          </div>
        ))
      )}
    </section>
  );
}

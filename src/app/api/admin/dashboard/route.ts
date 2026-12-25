import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import { formatDate } from '@/lib/utils/format';
import { getViewsByPath } from '@/lib/site/visits';

const DAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']; // getDay(): 0=周日

/** 取某天本地午夜 Date */
function dayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * GET /api/admin/dashboard → 仪表盘聚合数据（proxy + 内部 admin 双重校验）
 * 返回：4 张统计卡、最近文章（最新 5 篇）、近 7 天访问趋势（真实 PV）。
 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const now = new Date();
  const startOfToday = dayStart(now);
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startOf30d = new Date(startOfToday);
  startOf30d.setDate(startOfToday.getDate() - 30);
  const startOfPrev30d = new Date(startOf30d);
  startOfPrev30d.setDate(startOf30d.getDate() - 30);
  const startOf6dAgo = new Date(startOfToday);
  startOf6dAgo.setDate(startOfToday.getDate() - 6);

  const [
    publishedArticles,
    draftArticles,
    totalComments,
    pendingComments,
    articlesThisMonth,
    visit30d,
    visitPrev30d,
    recentArticles,
    sevenDayVisits,
  ] = await Promise.all([
    prisma.article.count({ where: { published: true } }),
    prisma.article.count({ where: { published: false } }),
    prisma.comment.count(),
    prisma.comment.count({ where: { status: 'pending' } }),
    prisma.article.count({ where: { createdAt: { gte: startOfMonth } } }),
    prisma.visit.count({ where: { createdAt: { gte: startOf30d } } }),
    prisma.visit.count({ where: { createdAt: { gte: startOfPrev30d, lt: startOf30d } } }),
    prisma.article.findMany({
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, slug: true, title: true, published: true, createdAt: true },
    }),
    prisma.visit.findMany({ where: { createdAt: { gte: startOf6dAgo } }, select: { createdAt: true } }),
  ]);

  // 近 7 天按本地日分桶（最旧→最新），label 为周几单字
  const trend = [];
  for (let i = 6; i >= 0; i--) {
    const bucketStart = new Date(startOfToday);
    bucketStart.setDate(startOfToday.getDate() - i);
    const bucketEnd = new Date(bucketStart);
    bucketEnd.setDate(bucketStart.getDate() + 1);
    const count = sevenDayVisits.filter((v) => v.createdAt >= bucketStart && v.createdAt < bucketEnd).length;
    trend.push({ label: DAY_LABELS[bucketStart.getDay()], count });
  }

  // 最热文章：按 all-time 累计浏览量 TOP5
  const viewsByPath = await getViewsByPath();
  const allArticles = await prisma.article.findMany({
    select: { id: true, slug: true, title: true, published: true },
  });
  const topArticles = allArticles
    .map((article) => ({
      id: article.id,
      slug: article.slug,
      title: article.title,
      published: article.published,
      views: viewsByPath.get(`/articles/${article.slug}`) ?? 0,
    }))
    .sort((a, b) => b.views - a.views)
    .slice(0, 5);

  return NextResponse.json({
    stats: {
      publishedArticles,
      draftArticles,
      totalComments,
      pendingComments,
      articlesThisMonth,
      visit30d,
      visitPrev30d,
    },
    recentArticles: recentArticles.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      published: p.published,
      createdAt: formatDate(p.createdAt),
    })),
    topArticles,
    trend,
  });
}

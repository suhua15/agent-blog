// 种子数据：把 mock 内容写入 SQLite
// 运行：npx prisma db seed
import bcrypt from 'bcryptjs';
import { PrismaClient } from '../src/generated/prisma/client';
import { SEED_ARTICLES } from '../src/data/articles';
import { PROJECTS } from '../src/data/projects';
import { ABOUT } from '../src/data/about';

const prisma = new PrismaClient();

// 管理员引导账号：生产值从 .env 注入，缺省值仅用于本地开发
const ADMIN_NAME = process.env.ADMIN_NAME ?? 'suhua';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'suhua@admin.dev';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin123';

async function main() {
  console.log('🌱 开始播种…');

  // ---------- 标签 ----------
  const tagNames = new Set<string>();
  SEED_ARTICLES.forEach((p) => p.tags.forEach((t) => tagNames.add(t)));
  PROJECTS.forEach((p) => p.tags.forEach((t) => tagNames.add(t)));

  const tagMap: Record<string, string> = {};
  for (const name of tagNames) {
    const tag = await prisma.tag.upsert({
      where: { name },
      update: {},
      create: { name },
    });
    tagMap[name] = tag.id;
  }
  console.log(`  标签 ${tagNames.size} 个`);

  // ---------- 文章 ----------
  for (const p of SEED_ARTICLES) {
    const article = await prisma.article.upsert({
      where: { slug: p.slug },
      update: { title: p.title },
      create: {
        slug: p.slug,
        title: p.title,
        content: `# ${p.title}\n\n（占位内容，P4 内容阶段填充）`,
        published: true,
        createdAt: new Date(p.date),
      },
    });
    // 关联标签
    for (const t of p.tags) {
      await prisma.articleTag.upsert({
        where: { articleId_tagId: { articleId: article.id, tagId: tagMap[t] } },
        update: {},
        create: { articleId: article.id, tagId: tagMap[t] },
      });
    }
  }
  console.log(`  文章 ${SEED_ARTICLES.length} 篇`);

  // ---------- 项目 ----------
  for (const p of PROJECTS) {
    const project = await prisma.project.upsert({
      where: { slug: p.slug },
      update: { name: p.name, lang: p.lang, desc: p.desc },
      create: { slug: p.slug, name: p.name, lang: p.lang, desc: p.desc },
    });
    for (const t of p.tags) {
      await prisma.projectTag.upsert({
        where: { projectId_tagId: { projectId: project.id, tagId: tagMap[t] } },
        update: {},
        create: { projectId: project.id, tagId: tagMap[t] },
      });
    }
  }
  console.log(`  项目 ${PROJECTS.length} 个`);

  // ---------- About 内容（Setting 表，JSON） ----------
  await prisma.setting.upsert({
    where: { key: 'about' },
    update: { value: JSON.stringify(ABOUT) },
    create: { key: 'about', value: JSON.stringify(ABOUT) },
  });
  console.log('  about 内容已写入 Setting');

  // ---------- 管理员引导账号（邮箱已存在则跳过） ----------
  const existingAdmin = await prisma.user.findUnique({ where: { email: ADMIN_EMAIL } });
  if (existingAdmin) {
    console.log(`  管理员 ${ADMIN_EMAIL} 已存在`);
  } else {
    try {
      await prisma.user.create({
        data: {
          name: ADMIN_NAME,
          email: ADMIN_EMAIL,
          password: await bcrypt.hash(ADMIN_PASSWORD, 12),
          role: 'admin',
        },
      });
      console.log(`  管理员 ${ADMIN_EMAIL} 已创建（role=admin）`);
    } catch (error) {
      const isUniqueConflict =
        typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
      if (!isUniqueConflict) throw error;
      console.log(`  跳过管理员创建：昵称 ${ADMIN_NAME} 已被占用（可用 ADMIN_NAME 指定其它昵称）`);
    }
  }

  console.log('✅ 播种完成');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

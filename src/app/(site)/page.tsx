import HeroSection from "@/components/home/HeroSection";
import ArticlesSection from "@/components/home/ArticlesSection";
import ProjectsSection from "@/components/home/ProjectsSection";
import AboutSection from "@/components/home/AboutSection";
import ContactSection from "@/components/home/ContactSection";
import { getHomeInfo } from "@/lib/site/homeInfo";
import { buildHomeStats } from "@/lib/site/homeStats";
import { prisma } from "@/lib/prisma";

/** 首页：只做区块组合，区块细节在各 Section 组件内 */
export default async function Home() {
  // 首页配置（统计条起点 + 联系方式）与项目列表一次取齐
  const [{ info, counts }, projects] = await Promise.all([
    getHomeInfo(),
    prisma.project.findMany({
      include: { tags: { include: { tag: true } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  // 项目为空时整块不渲染（导航入口同理由 (site)/layout 判空）
  const showProjects = projects.length > 0;
  const stats = buildHomeStats(counts, info.codingSince, new Date());

  return (
    <main className="wrap">
      <div className="scanline" />
      <HeroSection showProjects={showProjects} stats={stats} phrases={info.phrases} />
      <ArticlesSection />
      {showProjects && <ProjectsSection projects={projects} />}
      <AboutSection />
      <ContactSection contacts={info.contacts} />
    </main>
  );
}

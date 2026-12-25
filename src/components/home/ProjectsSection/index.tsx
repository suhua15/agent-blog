import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { cn } from "@/lib/utils/classNames";
import Pill from "@/components/ui/Pill";
import Reveal from "@/components/ui/Reveal";
import SectionHeading from "@/components/ui/SectionHeading";
import styles from "./index.module.css";

/** 首页项目卡片的数据形状（由首页查询后传入） */
export type ProjectWithTags = Prisma.ProjectGetPayload<{
  include: { tags: { include: { tag: true } } };
}>;

/** 卡片内容：可点击卡片与静态卡片共用 */
function ProjectCardContent({ project }: { project: ProjectWithTags }) {
  return (
    <>
      <div className={styles.top}>
        <span className={styles.name}>{project.name}</span>
        <span className={styles.lang}>{project.lang}</span>
      </div>
      <p className={styles.desc}>{project.desc}</p>
      {project.tags.map(({ tag }) => (
        <Pill key={tag.name}>{tag.name}</Pill>
      ))}
    </>
  );
}

/** 首页项目卡片；配置了 url 时整张卡片可点击（站内路径走 Link，外部地址新标签打开） */
export default function ProjectsSection({ projects }: { projects: ProjectWithTags[] }) {
  return (
    <section className="section" id="projects">
      <Reveal>
        <SectionHeading hash="#" title="projects" path="~/projects --recent" />
      </Reveal>

      <div className={styles.grid}>
        {projects.map((project) => (
          <Reveal key={project.slug}>
            {project.url === "" ? (
              <div className={styles.proj}>
                <ProjectCardContent project={project} />
              </div>
            ) : project.url.startsWith("/") ? (
              <Link className={cn(styles.proj, styles.clickable)} href={project.url}>
                <ProjectCardContent project={project} />
              </Link>
            ) : (
              <a
                className={cn(styles.proj, styles.clickable)}
                href={project.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ProjectCardContent project={project} />
              </a>
            )}
          </Reveal>
        ))}
      </div>
    </section>
  );
}

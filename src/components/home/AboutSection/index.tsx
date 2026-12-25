import { prisma } from "@/lib/prisma";
import type { TerminalLine } from "@/types";
import Reveal from "@/components/ui/Reveal";
import SectionHeading from "@/components/ui/SectionHeading";
import TerminalBlock from "@/components/terminal/TerminalBlock";

/** 关于：伪终端自述（内容来自数据库 Setting.about） */
export default async function AboutSection() {
  const setting = await prisma.setting.findUnique({ where: { key: "about" } });
  const lines: TerminalLine[] = setting ? (JSON.parse(setting.value) as TerminalLine[]) : [];

  return (
    <section className="section" id="about">
      <Reveal>
        <SectionHeading hash="#" title="about_me" path="~/README.md" />
      </Reveal>

      <Reveal>
        <TerminalBlock lines={lines} />
      </Reveal>
    </section>
  );
}

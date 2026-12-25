import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runWithWriteRetry } from "@/lib/retryableWrite";

/** GET /api/about → 返回 about 终端内容（TerminalLine[]） */
export async function GET() {
  const setting = await prisma.setting.findUnique({ where: { key: "about" } });
  return NextResponse.json(setting ? JSON.parse(setting.value) : []);
}

/** PUT /api/about → 保存 about 终端内容 */
export async function PUT(request: Request) {
  const body = await request.json();
  const value = JSON.stringify(body);
  await runWithWriteRetry('about.save', () =>
    prisma.setting.upsert({
      where: { key: "about" },
      update: { value },
      create: { key: "about", value },
    }),
  );
  return NextResponse.json({ ok: true });
}

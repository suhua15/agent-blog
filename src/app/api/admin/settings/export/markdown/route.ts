import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';

/**
 * 构建符合标准 Frontmatter 的 Markdown 文本
 */
function buildFrontmatterMarkdown(article: {
  title: string;
  slug: string;
  published: boolean;
  createdAt: Date;
  updatedAt: Date;
  tags: string[];
  content: string;
}): string {
  const frontmatter = [
    '---',
    `title: "${article.title.replace(/"/g, '\\"')}"`,
    `slug: "${article.slug}"`,
    `published: ${article.published}`,
    `createdAt: "${article.createdAt.toISOString()}"`,
    `updatedAt: "${article.updatedAt.toISOString()}"`,
    `tags: [${article.tags.map((t) => `"${t.replace(/"/g, '\\"')}"`).join(', ')}]`,
    '---',
    '',
    article.content,
  ].join('\n');

  return frontmatter;
}

/**
 * 极简 ZIP 打包器 (Pure TypeScript / Buffer，无需外部三方依赖)
 * 采用标准 PKZIP 规范，生成包含所有 Markdown 文章的 .zip 归档文件
 */
function createZipArchive(files: { name: string; content: string }[]): Buffer {
  const fileRecords: {
    nameBuffer: Buffer;
    contentBuffer: Buffer;
    crc: number;
    offset: number;
  }[] = [];

  const localHeaders: Buffer[] = [];
  let currentOffset = 0;

  // CRC-32 校验码计算表
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[i] = c >>> 0;
  }

  function calculateCrc32(buf: Buffer): number {
    let crc = 0 ^ -1;
    for (let i = 0; i < buf.length; i++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
    }
    return (crc ^ -1) >>> 0;
  }

  // 1. 构建每个文件的 Local File Header & File Data
  for (const file of files) {
    const nameBuffer = Buffer.from(file.name, 'utf8');
    const contentBuffer = Buffer.from(file.content, 'utf8');
    const crc = calculateCrc32(contentBuffer);
    const offset = currentOffset;

    fileRecords.push({ nameBuffer, contentBuffer, crc, offset });

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // General purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(0, 8); // Compression method (0 = store)
    localHeader.writeUInt16LE(0, 10); // File last mod time
    localHeader.writeUInt16LE(0, 12); // File last mod date
    localHeader.writeUInt32LE(crc, 14); // CRC-32
    localHeader.writeUInt32LE(contentBuffer.length, 18); // Compressed size
    localHeader.writeUInt32LE(contentBuffer.length, 22); // Uncompressed size
    localHeader.writeUInt16LE(nameBuffer.length, 26); // File name length
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localHeaders.push(localHeader, nameBuffer, contentBuffer);
    currentOffset += 30 + nameBuffer.length + contentBuffer.length;
  }

  const centralDirectoryOffset = currentOffset;
  const centralDirectoryHeaders: Buffer[] = [];
  let centralDirectorySize = 0;

  // 2. 构建 Central Directory Header
  for (const record of fileRecords) {
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central file header signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed to extract
    centralHeader.writeUInt16LE(0x0800, 8); // General purpose bit flag (UTF-8)
    centralHeader.writeUInt16LE(0, 10); // Compression method (0 = store)
    centralHeader.writeUInt16LE(0, 12); // File last mod time
    centralHeader.writeUInt16LE(0, 14); // File last mod date
    centralHeader.writeUInt32LE(record.crc, 16); // CRC-32
    centralHeader.writeUInt32LE(record.contentBuffer.length, 20); // Compressed size
    centralHeader.writeUInt32LE(record.contentBuffer.length, 24); // Uncompressed size
    centralHeader.writeUInt16LE(record.nameBuffer.length, 28); // File name length
    centralHeader.writeUInt16LE(0, 30); // Extra field length
    centralHeader.writeUInt16LE(0, 32); // File comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE(0, 38); // External file attributes
    centralHeader.writeUInt32LE(record.offset, 42); // Relative offset of local header

    centralDirectoryHeaders.push(centralHeader, record.nameBuffer);
    centralDirectorySize += 46 + record.nameBuffer.length;
  }

  // 3. 构建 End of Central Directory Record (EOCD)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where central directory starts
  eocd.writeUInt16LE(fileRecords.length, 8); // Number of central directory records on this disk
  eocd.writeUInt16LE(fileRecords.length, 10); // Total number of central directory records
  eocd.writeUInt32LE(centralDirectorySize, 12); // Size of central directory
  eocd.writeUInt32LE(centralDirectoryOffset, 16); // Offset of start of central directory
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localHeaders, ...centralDirectoryHeaders, eocd]);
}

/** GET /api/admin/settings/export/markdown → 导出全部文章为 .zip 打包的 Markdown 文件 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  const articles = await prisma.article.findMany({
    include: {
      tags: { select: { tag: { select: { name: true } } } },
    },
    orderBy: { createdAt: 'desc' },
  });

  const files = articles.map((article) => {
    const markdownContent = buildFrontmatterMarkdown({
      title: article.title,
      slug: article.slug,
      published: article.published,
      createdAt: article.createdAt,
      updatedAt: article.updatedAt,
      tags: article.tags.map((t) => t.tag.name),
      content: article.content,
    });

    const safeSlug = article.slug.replace(/[/\\?%*:|"<>]/g, '-');
    return {
      name: `${safeSlug}.md`,
      content: markdownContent,
    };
  });

  const zipBuffer = createZipArchive(files);
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const filename = `suhua-articles-markdown-${dateStr}.zip`;

  return new NextResponse(zipBuffer, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

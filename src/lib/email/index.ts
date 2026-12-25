import { randomBytes } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { sendMail } from './mailer';
import { renderVerifyEmailHtml } from './templates/verify-email';
import { renderResetPasswordEmailHtml } from './templates/reset-password-email';

/** 邮箱激活 Token 有效期：1 小时（秒） */
export const REGISTER_TOKEN_EXPIRY_SECONDS = 60 * 60;

/** 重置密码 Token 有效期：1 小时（秒） */
export const RESET_TOKEN_EXPIRY_SECONDS = 60 * 60;

/**
 * 为注册用户创建或更新待激活验证令牌，并发送深空鎏金激活邮件
 */
export async function sendRegisterVerificationEmail(params: {
  name: string;
  email: string;
  passwordHash: string;
}): Promise<{ ok: boolean; messageId?: string; simulated?: boolean }> {
  const { name, email, passwordHash } = params;

  // 生成 32 字节（256位）高熵随机 Token ，转成16进制字符串(每4bit对应一个hex字符，共64位hex字符)
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + REGISTER_TOKEN_EXPIRY_SECONDS * 1000);
  const payload = JSON.stringify({ name, passwordHash });

  // 幂等原子存储：基于 [identifier, type] 复合唯一索引原子更新或创建，彻底杜绝并发竞态
  await runWithWriteRetry('verificationToken.register', () =>
    prisma.verificationToken.upsert({
      where: {
        identifier_type: {
          identifier: email,
          type: 'REGISTER',
        },
      },
      update: {
        token,
        payload,
        expiresAt,
        createdAt: new Date(),
      },
      create: {
        token,
        identifier: email,
        type: 'REGISTER',
        payload,
        expiresAt,
      },
    }),
  );

  // 渲染并发送 HTML 邮件
  const { subject, html, text } = renderVerifyEmailHtml({ name, email, token });
  const result = await sendMail({
    to: email,
    subject,
    html,
    text,
  });

  return { ok: true, messageId: result.messageId, simulated: result.simulated };
}

/**
 * 为忘记密码的用户创建或更新重置密码令牌，并发送深空鎏金密码重置邮件
 */
export async function sendResetPasswordEmail(params: {
  name: string;
  email: string;
}): Promise<{ ok: boolean; messageId?: string; simulated?: boolean }> {
  const { name, email } = params;

  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + RESET_TOKEN_EXPIRY_SECONDS * 1000);

  // 幂等原子存储：基于 [identifier, type] 复合唯一索引原子更新或创建，彻底杜绝并发竞态
  await runWithWriteRetry('verificationToken.reset', () =>
    prisma.verificationToken.upsert({
      where: {
        identifier_type: {
          identifier: email,
          type: 'RESET_PASSWORD',
        },
      },
      update: {
        token,
        expiresAt,
        createdAt: new Date(),
      },
      create: {
        token,
        identifier: email,
        type: 'RESET_PASSWORD',
        expiresAt,
      },
    }),
  );

  // 渲染并发送 HTML 邮件
  const { subject, html, text } = renderResetPasswordEmailHtml({ name, email, token });
  const result = await sendMail({
    to: email,
    subject,
    html,
    text,
  });

  return { ok: true, messageId: result.messageId, simulated: result.simulated };
}

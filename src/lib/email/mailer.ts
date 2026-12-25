import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

function getSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '465', 10);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || (user ? `suhua.site <${user}>` : 'suhua.site <noreply@suhua.site>');

  if (!host || !user || !pass) {
    return null;
  }

  return { host, port, secure, user, pass, from };
}

let transporter: Transporter | null = null;

function getTransporter(): Transporter | null {
  const config = getSmtpConfig();
  if (!config) return null;

  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: {
        user: config.user,
        pass: config.pass,
      },
    });
  }
  return transporter;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

/**
 * 发送邮件核心方法
 * - 若配置了 SMTP 环境变量，走真实 SMTP 发送
 * - 若未配置 SMTP 环境变量，则优雅降级为本地控制台输出（Console 模拟），不阻塞本地开发与测试
 */
export async function sendMail(options: SendMailOptions): Promise<{ success: boolean; messageId?: string; simulated?: boolean }> {
  const config = getSmtpConfig();
  const transport = getTransporter();

  if (!config || !transport) {
    // 模拟控制台发送（适用于本地无 SMTP 账号时的开发与调试）
    console.log('\n================== 📧 [DEV EMAIL SIMULATOR] ==================');
    console.log(`To: ${options.to}`);
    console.log(`Subject: ${options.subject}`);
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('------------------------------------------------------------');
    console.log(options.text || '(HTML Email Content Rendered)');
    console.log('============================================================\n');
    return { success: true, simulated: true, messageId: `simulated-${Date.now()}` };
  }

  try {
    const info = await transport.sendMail({
      from: config.from,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
    });
    return { success: true, messageId: info.messageId, simulated: false };
  } catch (error) {
    console.error('❌ Failed to send email via SMTP:', error);
    throw new Error(error instanceof Error ? error.message : '邮件发送服务异常');
  }
}

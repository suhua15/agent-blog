import { getSiteUrl } from '@/lib/site/url';

interface VerifyEmailTemplateParams {
  name: string;
  email: string;
  token: string;
}

/**
 * 渲染注册验证邮件的 HTML 模板
 * 配色与视觉规范对齐 docs/design/00-配色方案说明.md：
 * - 主背景：深空黑 #0a0c10
 * - 卡片底色：次背景 #0e1116，边框 #1c222c
 * - 重点发光色：鎏金 #ffbf00，暗部 #cc9a00
 * - 次重点色：紫罗兰 #8b7cf6
 * - 主文字：#cdd6e0，弱化文字：#5b6676，次级文字：#8b96a5
 */
export function renderVerifyEmailHtml({ name, token }: VerifyEmailTemplateParams): {
  subject: string;
  html: string;
  text: string;
} {
  const siteUrl = getSiteUrl();
  const verifyUrl = `${siteUrl}/auth/verify?token=${encodeURIComponent(token)}`;

  const subject = `【suhua.site】请验证您的邮箱以激活账号`;

  const text = `您好 ${name}，\n\n欢迎加入 suhua.site 社区！请在浏览器中打开以下链接完成邮箱验证并激活账号：\n\n${verifyUrl}\n\n该链接在 1 小时内有效。如果您并未在 suhua.site 申请注册，请忽略此邮件。\n\n© suhua.site`;

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>验证您的邮箱 - suhua.site</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0a0c10; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased; color: #cdd6e0;">
  <!-- 外层全屏容器 -->
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #0a0c10; width: 100%; min-height: 100vh; padding: 40px 16px;">
    <tr>
      <td align="center" valign="top">
        <!-- 核心卡片容器 (最大宽 540px) -->
        <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 540px; background-color: #0e1116; border: 1px solid #1c222c; border-radius: 12px; overflow: hidden; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);">

          <!-- 顶部品牌栏 -->
          <tr>
            <td align="center" style="padding: 36px 32px 20px 32px; border-bottom: 1px solid #141922;">
              <table border="0" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center">
                    <!-- 终端风鎏金图标 -->
                    <div style="display: inline-block; width: 44px; height: 44px; line-height: 44px; border-radius: 10px; background-color: #11151c; border: 1px solid #2a3240; text-align: center; margin-bottom: 12px; box-shadow: 0 0 18px rgba(255, 191, 0, 0.15);">
                      <span style="font-size: 22px; color: #ffbf00; font-family: 'JetBrains Mono', monospace; font-weight: bold;">⚡</span>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td align="center">
                    <span style="font-family: 'JetBrains Mono', 'Fira Code', Menlo, monospace; font-size: 18px; font-weight: 700; color: #ffbf00; letter-spacing: 0.5px;">suhua.site</span>
                    <span style="font-family: 'JetBrains Mono', Menlo, monospace; font-size: 14px; color: #5b6676; margin-left: 6px;">/ Blog</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 邮件主体内容 -->
          <tr>
            <td style="padding: 32px 32px 24px 32px;">

              <!-- 欢迎内嵌提示面板 -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #11151c; border: 1px solid #1c222c; border-radius: 8px; margin-bottom: 28px;">
                <tr>
                  <td style="padding: 20px;">
                    <div style="font-size: 16px; font-weight: 600; color: #ffffff; margin-bottom: 8px;">
                      欢迎加入 suhua.site 社区，<span style="color: #ffbf00;">${name}</span>！
                    </div>
                    <div style="font-size: 13px; line-height: 1.6; color: #8b96a5;">
                      您的账号已提交注册申请。为了保障账号与数据安全，请点击下方按钮完成邮箱有效性验证并正式激活账号。
                    </div>
                  </td>
                </tr>
              </table>

              <!-- 主行动按钮 (鎏金高亮发光) -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-bottom: 30px;">
                <tr>
                  <td align="center">
                    <a href="${verifyUrl}" target="_blank" style="display: block; width: 100%; box-sizing: border-box; background-color: #ffbf00; color: #0a0c10; text-decoration: none; font-size: 15px; font-weight: 700; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; text-align: center; padding: 14px 24px; border-radius: 8px; box-shadow: 0 0 20px rgba(255, 191, 0, 0.35);">
                      验证邮箱并激活账号 &rarr;
                    </a>
                  </td>
                </tr>
              </table>

              <!-- 备用文本链接与提示 -->
              <table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-bottom: 8px;">
                <tr>
                  <td>
                    <div style="font-size: 12px; color: #8b96a5; line-height: 1.6; margin-bottom: 8px;">
                      如果上方按钮无法点击，请复制以下链接粘贴到浏览器地址栏打开：
                    </div>
                    <div style="background-color: #0a0c10; border: 1px solid #1c222c; border-radius: 6px; padding: 10px 12px; word-break: break-all; font-family: 'JetBrains Mono', 'Fira Code', Menlo, monospace; font-size: 11px; line-height: 1.5;">
                      <a href="${verifyUrl}" target="_blank" style="color: #8b7cf6; text-decoration: none;">${verifyUrl}</a>
                    </div>
                    <div style="font-size: 12px; color: #5b6676; margin-top: 10px;">
                      ⏳ 该激活链接有效期为 <strong style="color: #cdd6e0;">1 小时</strong>，逾期失效。
                    </div>
                  </td>
                </tr>
              </table>

            </td>
          </tr>

          <!-- 底部版权与免责声明 -->
          <tr>
            <td align="center" style="padding: 20px 32px 28px 32px; border-top: 1px solid #141922; background-color: #0a0c10;">
              <p style="margin: 0 0 6px 0; font-size: 12px; color: #5b6676; line-height: 1.5;">
                如果您未曾在 suhua.site 申请注册账号，请直接忽略此邮件。
              </p>
              <p style="margin: 0; font-size: 11px; color: #404956; font-family: 'JetBrains Mono', monospace;">
                &copy; 2026 suhua.site &middot; All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}

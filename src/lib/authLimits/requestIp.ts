/**
 * 来源 IP（限流桶的**弱身份**）：`x-forwarded-for` **最右段** → 退 `x-real-ip` → 都没有则 null。
 * 取最右段是因为 Nginx 把真实对端追加在最后，最左段客户端自己能写；加 CDN / WAF 后口径必须同步改。
 * 拿不到 IP **不限流**但打一行 warn：宁可漏，也不因为部署漏配把所有人算进一个桶（`部署与运维/index.md` §5.3）。
 */

/** 只提醒一次 —— 漏配是部署级事实，不该按请求刷屏 */
let warnedMissingRequestIp = false;

export function resolveRequestIp(headers: Headers): string | null {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    // 从右往左取第一个非空段：最右段才是反代追加的真实对端
    const parts = forwarded.split(',');
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const candidate = parts[index].trim();
      if (candidate) return candidate;
    }
  }

  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  if (!warnedMissingRequestIp) {
    warnedMissingRequestIp = true;
    console.warn(
      '[Auth Limit] 取不到来源 IP（x-forwarded-for 与 x-real-ip 都没有），本次不做 IP 限流 —— 检查反代是否传了这两个头',
    );
  }
  return null;
}

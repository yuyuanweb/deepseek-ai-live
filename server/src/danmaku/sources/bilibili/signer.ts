import { createHash, createHmac, randomUUID } from 'node:crypto';

/**
 * B 站直播开放平台请求签名：
 * 将所有 x-bili-* 头按 key 排序拼成 `key:value\n...`，用 AccessKeySecret 做 HMAC-SHA256
 */
export function signBiliRequest(body: string, accessKeyId: string, accessKeySecret: string): Record<string, string> {
  const biliHeaders: Record<string, string> = {
    'x-bili-accesskeyid': accessKeyId,
    'x-bili-content-md5': createHash('md5').update(body).digest('hex'),
    'x-bili-signature-method': 'HMAC-SHA256',
    'x-bili-signature-nonce': randomUUID(),
    'x-bili-signature-version': '1.0',
    'x-bili-timestamp': String(Math.floor(Date.now() / 1000)),
  };
  const canonical = Object.keys(biliHeaders)
    .sort()
    .map((k) => `${k}:${biliHeaders[k]}`)
    .join('\n');

  return {
    ...biliHeaders,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: createHmac('sha256', accessKeySecret).update(canonical).digest('hex'),
  };
}

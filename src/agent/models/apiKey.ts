import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { AskFreeModel } from '@/generated/prisma/client';

/**
 * 免费模型池的 Key 加密层：AES-256-GCM 对称加密，主密钥只存在于服务端环境变量。
 *
 * 密文自描述版本：`<版本>:<iv>:<tag>:<密文>`（各段 base64）。解密按**版本前缀**去钥匙环取钥匙 ——
 * 轮换主密钥时把旧值改名为 `ASK_MODEL_SECRET_PREV` 与新值并存，老密文仍能解开，迁移完再删旧值。
 */

const ALGORITHM = 'aes-256-gcm';
const INITIALIZATION_VECTOR_BYTES = 12;
const MASTER_KEY_BYTES = 32;
const CURRENT_KEY_ENV = 'ASK_MODEL_SECRET';
const PREVIOUS_KEY_ENV = 'ASK_MODEL_SECRET_PREV';

interface MasterKey {
  version: string;
  bytes: Buffer;
}

function parseMasterKey(raw: string | undefined, environmentVariableName: string): MasterKey | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  const separatorAt = trimmed.indexOf(':');
  if (separatorAt <= 0) {
    throw new Error(`${environmentVariableName} 应为 "k<版本>:<base64>" 形式`);
  }

  const bytes = Buffer.from(trimmed.slice(separatorAt + 1), 'base64');
  if (bytes.length !== MASTER_KEY_BYTES) {
    throw new Error(`${environmentVariableName} 必须解出 ${MASTER_KEY_BYTES} 字节密钥`);
  }

  return { version: trimmed.slice(0, separatorAt), bytes };
}

/** 按密文里的版本前缀取主密钥字节：先看当前值，再看轮换窗口期内的上一代 */
function findMasterKeyBytes(version: string): Buffer | null {
  for (const environmentVariableName of [CURRENT_KEY_ENV, PREVIOUS_KEY_ENV]) {
    const masterKey = parseMasterKey(process.env[environmentVariableName], environmentVariableName);
    if (masterKey?.version === version) return masterKey.bytes;
  }
  return null;
}

/** 当前用于加密的主密钥。缺失即抛错 —— 保存路径必须 fail closed，绝不退回存明文 */
function requireCurrentMasterKey(): MasterKey {
  const masterKey = parseMasterKey(process.env[CURRENT_KEY_ENV], CURRENT_KEY_ENV);
  if (!masterKey) throw new Error(`${CURRENT_KEY_ENV} 未配置，无法加密模型 Key`);
  return masterKey;
}

export function sealModelKey(plaintext: string): string {
  const { version, bytes } = requireCurrentMasterKey();
  const initializationVector = randomBytes(INITIALIZATION_VECTOR_BYTES);
  const cipher = createCipheriv(ALGORITHM, bytes, initializationVector);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

  return [
    version,
    initializationVector.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

export function openModelKey(sealed: string): string {
  const [version, initializationVector, authTag, encrypted] = sealed.split(':');
  if (!version || !initializationVector || !authTag || !encrypted) {
    throw new Error('模型 Key 密文格式不认识');
  }

  const bytes = findMasterKeyBytes(version);
  if (!bytes) {
    throw new Error(`找不到版本 "${version}" 的主密钥（轮换后需保留 ASK_MODEL_SECRET_PREV）`);
  }

  const decipher = createDecipheriv(
    ALGORITHM,
    bytes,
    Buffer.from(initializationVector, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(authTag, 'base64'));

  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, 'base64')),
    decipher.final(), // 认证标签在这里校验：密文被篡改或钥匙不对都会抛错
  ]).toString('utf8');
}

/** 后台回显用的掩码：只留尾部 4 位，绝不回明文 */
export function maskModelKey(plaintext: string): string {
  return plaintext.length > 8 ? `${plaintext.slice(0, 3)}…${plaintext.slice(-4)}` : '••••';
}

/**
 * 解析条目实际使用的模型 Key（唯一通道：解密 `apiKeyEnc`）。
 *
 * 解不开（密文缺失、主密钥缺失或不匹配、密文损坏）一律返回 null 按不可用处理，且**不改 `enabled`** ——
 * 配置错误不该被记成模型熔断，人工修好后立即恢复。
 */
export function resolveModelApiKey(model: Pick<AskFreeModel, 'id' | 'apiKeyEnc'>): string | null {
  const cipher = model.apiKeyEnc?.trim();
  if (!cipher) return null;

  try {
    const apiKey = openModelKey(cipher).trim();
    return apiKey || null;
  } catch (error) {
    console.warn(
      `[Ask Model Key] 条目 ${model.id} 的密文解不开，按不可用处理：`,
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

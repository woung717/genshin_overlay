// Chrome/Edge unpacked extension의 고정 ID.
// extension/manifest.json의 public key로부터 Chrome과 동일한 방식으로 계산한다.
// 키를 바꾸면 Native Host allowlist도 함께 바뀌므로 반드시 재설치해야 한다.
import crypto from 'node:crypto';

export const EXTENSION_PUBLIC_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAiz91gvbIhs+7hHKD+ZGkBIHQTnCQtPTQN2Y3p3fp9R5BMOTcfKGjq5blO9Bm1KKcqretaA00/5AkGU7LPMQMmGx9RI+3lIiTHDoTdciYoTyuouiR4QbOXd9j15/3CM9A0DotAslZ+oi5+ZegJV9uCHsQRDxKtszohW1ETedNdc2na1GP9jedGG6NKUG9l+9ur9Ijbiv+VBzU5PJB4CDqV8jo/k899eBjoWv5bcqbD2F4FuzmEp548lZRkh7WV2CLzVWWF60aRmOmg8qhEkTrqp2dxJYAVXxv+RPgNuU32/ANgOF4TfvWk95mwOUoB9Cij8gG8yjP3fL1+nFEc3S84QIDAQAB';

export function extensionIdFromPublicKey(publicKey: string): string {
  const digest = crypto.createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 32);
  return [...digest].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

export const DEFAULT_EXTENSION_ID = extensionIdFromPublicKey(EXTENSION_PUBLIC_KEY);

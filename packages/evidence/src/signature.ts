import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import { sha256Tagged } from './hash.js';

export interface EvidenceSigningKey {
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
}

/** SIGNATURE 文件内容：Ed25519 对 manifest.json 原始字节的签名（可离线验证）。 */
export interface EvidenceSignatureFile {
  readonly formatVersion: 1;
  readonly algorithm: 'ed25519';
  readonly signedFile: 'manifest.json';
  readonly publicKeyPem: string;
  readonly signature: string;
  readonly manifestSha256: string;
}

export function generateEvidenceSigningKey(): EvidenceSigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** 设备指纹：对公钥 SPKI DER 求 sha256，避免 PEM 换行差异。 */
export function fingerprintPublicKey(publicKeyPem: string): string {
  const key = createPublicKey(publicKeyPem);
  const der = key.export({ type: 'spki', format: 'der' });
  return `sha256:${createHash('sha256').update(der).digest('hex')}`;
}

export function publicKeysEqual(a: string, b: string): boolean {
  try {
    const derA = createPublicKey(a).export({ type: 'spki', format: 'der' });
    const derB = createPublicKey(b).export({ type: 'spki', format: 'der' });
    return Buffer.compare(derA, derB) === 0;
  } catch {
    return false;
  }
}

export function signManifestBytes(
  manifestBytes: string | Uint8Array,
  privateKeyPem: string,
): string {
  const key = createPrivateKey(privateKeyPem);
  return sign(null, Buffer.from(manifestBytes), key).toString('base64');
}

export function verifyManifestBytes(
  manifestBytes: string | Uint8Array,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const key = createPublicKey(publicKeyPem);
    return verify(null, Buffer.from(manifestBytes), key, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

export function createSignatureFile(
  manifestBytes: string | Uint8Array,
  key: EvidenceSigningKey,
): EvidenceSignatureFile {
  return {
    formatVersion: 1,
    algorithm: 'ed25519',
    signedFile: 'manifest.json',
    publicKeyPem: key.publicKeyPem,
    signature: signManifestBytes(manifestBytes, key.privateKeyPem),
    manifestSha256: sha256Tagged(manifestBytes),
  };
}

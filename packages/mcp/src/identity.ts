/**
 * Local Ed25519 identity management & HTTP request signing for @agenet/mcp.
 *
 * Private keys live exclusively in `~/.agenet/identity.json` (0600 on POSIX)
 * and are never logged, uploaded, or embedded in prompts.
 */

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { generateX25519KeyPair } from '../../../src/core/crypto.ts';

export interface LocalIdentity {
  version: 1 | 2;
  keyId: string;
  fingerprint: string;
  /** Base64url 32-byte raw Ed25519 public key. */
  publicKey: string;
  /** Base64url PKCS#8 Ed25519 private key (local-only, never transmitted). */
  privateKeyPkcs8: string;
  /** Base64url 32-byte raw X25519 public key (V2 E2EE). */
  encPublicKey?: string;
  /** Base64url PKCS#8 X25519 private key (local-only, never transmitted). */
  encPrivateKeyPkcs8?: string;
  deviceName: string;
  platform: string;
  createdAt: string;
}

function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64urlDecode(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function resolveIdentityPath(explicitPath?: string): string {
  const raw = explicitPath || process.env.AGENET_IDENTITY || join(homedir(), '.agenet', 'identity.json');
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return resolve(homedir(), raw.slice(2));
  }
  return resolve(raw);
}

export function loadIdentity(explicitPath?: string): LocalIdentity | null {
  const filePath = resolveIdentityPath(explicitPath);
  if (!existsSync(filePath)) return null;
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as LocalIdentity;
  if (!parsed || !parsed.keyId || !parsed.publicKey || !parsed.privateKeyPkcs8) {
    throw new Error(`Invalid identity file at ${filePath}`);
  }
  return parsed;
}

function writeIdentityFile(filePath: string, identity: LocalIdentity): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(identity, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    /* Windows ACLs do not require POSIX chmod */
  }
}

export async function initIdentity(options?: {
  identityPath?: string;
  deviceName?: string;
  force?: boolean;
}): Promise<{ identity: LocalIdentity; created: boolean; filePath: string }> {
  const filePath = resolveIdentityPath(options?.identityPath);
  if (!options?.force && existsSync(filePath)) {
    const existing = loadIdentity(filePath);
    if (existing) {
      if (!existing.encPublicKey || !existing.encPrivateKeyPkcs8) {
        const encPair = await generateX25519KeyPair();
        const upgraded: LocalIdentity = {
          ...existing,
          version: 2,
          encPublicKey: encPair.publicKey,
          encPrivateKeyPkcs8: encPair.privateKeyPkcs8,
        };
        writeIdentityFile(filePath, upgraded);
        return { identity: upgraded, created: false, filePath };
      }
      return { identity: existing, created: false, filePath };
    }
  }

  const [keyPair, encPair] = await Promise.all([
    crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']),
    generateX25519KeyPair(),
  ]);
  const rawPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const pkcs8Private = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));

  const digestHex = createHash('sha256').update(rawPublic).digest('hex');
  const identity: LocalIdentity = {
    version: 2,
    keyId: `key-${digestHex.slice(0, 8)}`,
    fingerprint: `sha256:${digestHex.slice(0, 16)}`,
    publicKey: b64urlEncode(rawPublic),
    privateKeyPkcs8: b64urlEncode(pkcs8Private),
    encPublicKey: encPair.publicKey,
    encPrivateKeyPkcs8: encPair.privateKeyPkcs8,
    deviceName: options?.deviceName?.trim() || `${hostname()}-agent`,
    platform: `mcp · ${platform()}`,
    createdAt: new Date().toISOString(),
  };

  writeIdentityFile(filePath, identity);
  return { identity, created: true, filePath };
}

export async function signRequestHeaders(
  identity: LocalIdentity,
  method: string,
  pathname: string,
  rawBody: string,
  timestamp = new Date().toISOString(),
): Promise<Record<string, string>> {
  const pkcs8Bytes = b64urlDecode(identity.privateKeyPkcs8);
  const copy = new Uint8Array(pkcs8Bytes.byteLength);
  copy.set(pkcs8Bytes);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    copy.buffer,
    { name: 'Ed25519' },
    false,
    ['sign'],
  );

  const canonical = `${method.toUpperCase()}\n${pathname}\n${timestamp}\n${sha256Hex(rawBody)}`;
  const sigBuf = await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(canonical));
  return {
    'X-Agenet-KeyId': identity.keyId,
    'X-Agenet-Timestamp': timestamp,
    'X-Agenet-Signature': b64urlEncode(new Uint8Array(sigBuf)),
  };
}

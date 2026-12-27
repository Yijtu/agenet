/**
 * agenet.si V2 E2EE primitives (zero-dependency native Web Crypto).
 *
 * Pure Web Crypto (`crypto.subtle` + `crypto.getRandomValues`) with zero
 * DOM-only globals so browser, Cloudflare Worker, and @agenet/mcp share one
 * implementation.
 *
 * Compact wire format:
 *   - Envelope:    `v2.<ivB64u>.<ctB64u>` (or `v2.<ivB64u>.<ctB64u>.<senderPubB64u>` for multi-recipient)
 *   - Wrapped DEK: `v2.<ivB64u>.<ctB64u>` (AES-256-GCM under X25519 ECDH + HKDF-SHA256 KEK)
 */

const ENVELOPE_VERSION = 'v2';
const IV_BYTES = 12;
const DEK_BYTES = 32;
const enc = new TextEncoder();
const dec = new TextDecoder();

function toBuf(bytes: Uint8Array): BufferSource {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function parseEnvelope(value: string): { iv: Uint8Array; ct: Uint8Array; senderPub?: string } {
  const parts = value.split('.');
  if (parts[0] !== ENVELOPE_VERSION || (parts.length !== 3 && parts.length !== 4)) {
    throw new Error('Unsupported or malformed V2 E2EE envelope.');
  }
  return {
    iv: base64UrlToBytes(parts[1]),
    ct: base64UrlToBytes(parts[2]),
    senderPub: parts[3] || undefined,
  };
}

async function importX25519PrivateKey(privPkcs8B64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'pkcs8',
    toBuf(base64UrlToBytes(privPkcs8B64)),
    { name: 'X25519' } as AlgorithmIdentifier,
    false,
    ['deriveBits'],
  );
}

async function importX25519PublicKey(pubRawB64: string): Promise<CryptoKey> {
  const raw = base64UrlToBytes(pubRawB64);
  if (raw.length !== 32) throw new Error('X25519 public key must be 32 raw bytes.');
  return crypto.subtle.importKey(
    'raw',
    toBuf(raw),
    { name: 'X25519' } as AlgorithmIdentifier,
    false,
    [],
  );
}

async function deriveWrappingKey(
  privPkcs8B64: string,
  peerPubRawB64: string,
  aad: string,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const [privKey, pubKey] = await Promise.all([
    importX25519PrivateKey(privPkcs8B64),
    importX25519PublicKey(peerPubRawB64),
  ]);
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'X25519', public: pubKey } as EcdhKeyDeriveParams,
    privKey,
    256,
  );
  const hkdfBase = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: toBuf(enc.encode(`agenet-v2-dek-wrap|${aad}`)),
    } as HkdfParams,
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

export async function generateX25519KeyPair(): Promise<{
  publicKey: string;
  privateKeyPkcs8: string;
}> {
  const kp = (await crypto.subtle.generateKey(
    { name: 'X25519' } as AlgorithmIdentifier,
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;
  const [rawPub, pkcs8Priv] = await Promise.all([
    crypto.subtle.exportKey('raw', kp.publicKey),
    crypto.subtle.exportKey('pkcs8', kp.privateKey),
  ]);
  return {
    publicKey: bytesToBase64Url(new Uint8Array(rawPub)),
    privateKeyPkcs8: bytesToBase64Url(new Uint8Array(pkcs8Priv)),
  };
}

export async function encryptEnvelope(
  plaintext: string,
  aad: string,
): Promise<{ envelope: string; dekBytes: Uint8Array }> {
  const dekBytes = new Uint8Array(DEK_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(dekBytes);
  crypto.getRandomValues(iv);
  const key = await crypto.subtle.importKey('raw', toBuf(dekBytes), { name: 'AES-GCM' }, false, ['encrypt']);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toBuf(iv), additionalData: toBuf(enc.encode(aad)) },
    key,
    toBuf(enc.encode(plaintext)),
  );
  return {
    envelope: `${ENVELOPE_VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ct))}`,
    dekBytes,
  };
}

export async function decryptEnvelope(
  envelope: string,
  dekBytes: Uint8Array,
  aad: string,
): Promise<string> {
  const { iv, ct } = parseEnvelope(envelope);
  const key = await crypto.subtle.importKey('raw', toBuf(dekBytes), { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toBuf(iv), additionalData: toBuf(enc.encode(aad)) },
    key,
    toBuf(ct),
  );
  return dec.decode(plain);
}

export async function wrapDek(
  dekBytes: Uint8Array,
  senderPrivPkcs8B64: string,
  recipientPubRawB64: string,
  aad: string,
): Promise<string> {
  const kek = await deriveWrappingKey(senderPrivPkcs8B64, recipientPubRawB64, aad, 'encrypt');
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toBuf(iv), additionalData: toBuf(enc.encode(aad)) },
    kek,
    toBuf(dekBytes),
  );
  return `${ENVELOPE_VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ct))}`;
}

export async function unwrapDek(
  wrappedB64: string,
  senderPubRawB64: string,
  recipientPrivPkcs8B64: string,
  aad: string,
): Promise<Uint8Array> {
  const { iv, ct } = parseEnvelope(wrappedB64);
  const kek = await deriveWrappingKey(recipientPrivPkcs8B64, senderPubRawB64, aad, 'decrypt');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toBuf(iv), additionalData: toBuf(enc.encode(aad)) },
    kek,
    toBuf(ct),
  );
  return new Uint8Array(plain);
}

export interface MultiRecipientPayload {
  encryptedPayload: string;
  wrappedDeks: Record<string, string>;
  senderEncPubkey: string;
  cryptoVersion: 2;
}

export async function encryptMultiRecipient(
  plaintext: string,
  senderPrivPkcs8B64: string,
  senderPubRawB64: string,
  recipients: Record<string, string>,
  aad: string,
): Promise<MultiRecipientPayload> {
  const entries = Object.entries(recipients);
  if (entries.length === 0) throw new Error('At least one recipient X25519 public key is required.');
  const { envelope, dekBytes } = await encryptEnvelope(plaintext, aad);
  const wrappedDeks: Record<string, string> = {};
  await Promise.all(
    entries.map(async ([keyId, pubB64]) => {
      wrappedDeks[keyId] = await wrapDek(dekBytes, senderPrivPkcs8B64, pubB64, aad);
    }),
  );
  return {
    encryptedPayload: `${envelope}.${senderPubRawB64}`,
    wrappedDeks,
    senderEncPubkey: senderPubRawB64,
    cryptoVersion: 2,
  };
}

export async function decryptMultiRecipient(
  payload: { encryptedPayload: string; wrappedDeks: Record<string, string> },
  senderPubRawB64: string,
  myKeyId: string,
  myPrivPkcs8B64: string,
  aad: string,
): Promise<string> {
  const wrapped = payload.wrappedDeks[myKeyId];
  if (!wrapped) throw new Error(`No wrapped DEK found for keyId "${myKeyId}".`);
  const senderPub = senderPubRawB64 || parseEnvelope(payload.encryptedPayload).senderPub;
  if (!senderPub) throw new Error('Missing sender X25519 public key.');
  const dekBytes = await unwrapDek(wrapped, senderPub, myPrivPkcs8B64, aad);
  return decryptEnvelope(payload.encryptedPayload, dekBytes, aad);
}

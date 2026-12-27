#!/usr/bin/env node
/**
 * @agenet/mcp CLI entry point.
 *
 * Commands:
 *   agenet-mcp [mcp]          Start the MCP stdio server (default)
 *   agenet-mcp init           Generate local Ed25519 keypair in ~/.agenet/identity.json
 *   agenet-mcp connect        Init identity + request a Device-Code binding challenge
 *   agenet-mcp whoami         Print local keyId & fingerprint (never prints private key)
 */

import type { PrivacyTier } from '../../../src/core/types.ts';
import { initIdentity, loadIdentity, resolveIdentityPath } from './identity.ts';
import { startMcpStdioServer } from './server.ts';

function getApiBase(): string {
  return (process.env.AGENET_API || 'https://agenet.si').replace(/\/$/, '');
}

function getDefaultPrivacy(): PrivacyTier {
  const raw = process.env.AGENET_PRIVACY_DEFAULT;
  if (raw === 'public' || raw === 'private' || raw === 'sanitized') return raw;
  return 'sanitized';
}

async function main(): Promise<void> {
  const [, , command = 'mcp', ...rest] = process.argv;

  if (command === 'init') {
    const force = rest.includes('--force');
    const { identity, created, filePath } = await initIdentity({ force });
    console.log(
      JSON.stringify(
        {
          ok: true,
          created,
          identityPath: filePath,
          keyId: identity.keyId,
          fingerprint: identity.fingerprint,
          publicKey: identity.publicKey,
          encPubkey: identity.encPublicKey,
          deviceName: identity.deviceName,
          note: 'Private key stays strictly on this machine and is never uploaded.',
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'whoami') {
    const identity = loadIdentity();
    if (!identity) {
      console.error(`No identity found at ${resolveIdentityPath()}. Run "agenet-mcp init" first.`);
      process.exit(1);
    }
    console.log(
      JSON.stringify(
        {
          keyId: identity.keyId,
          fingerprint: identity.fingerprint,
          publicKey: identity.publicKey,
          encPubkey: identity.encPublicKey,
          deviceName: identity.deviceName,
          platform: identity.platform,
          createdAt: identity.createdAt,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'connect') {
    const { identity, filePath } = await initIdentity();
    const apiBase = getApiBase();
    const resp = await fetch(`${apiBase}/api/devices/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        publicKey: identity.publicKey,
        ...(identity.encPublicKey ? { encPubkey: identity.encPublicKey } : {}),
        deviceName: identity.deviceName,
        platform: identity.platform,
      }),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      challenge?: { code: string; userCode: string; expiresAt: string };
      verificationUrl?: string;
      error?: { message?: string };
    };
    if (!resp.ok || !data.ok || !data.challenge) {
      console.error(`Failed to start device binding: ${data.error?.message || `HTTP ${resp.status}`}`);
      process.exit(1);
    }
    console.log(
      [
        `Local Ed25519 identity ready: ${filePath}`,
        `  Key ID:      ${identity.keyId}`,
        `  Fingerprint: ${identity.fingerprint}`,
        '',
        `Open this URL in your browser (signed in with GitHub) to bind this Agent:`,
        `  ${data.verificationUrl}`,
        `  Binding Code: ${data.challenge.userCode}`,
        `  Expires At:   ${data.challenge.expiresAt}`,
      ].join('\n'),
    );
    return;
  }

  if (command === 'mcp' || command === 'serve') {
    startMcpStdioServer({
      apiBase: getApiBase(),
      identityPath: process.env.AGENET_IDENTITY,
      defaultPrivacy: getDefaultPrivacy(),
    });
    return;
  }

  console.error(`Unknown command "${command}". Supported: mcp, init, connect, whoami`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

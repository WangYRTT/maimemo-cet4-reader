/**
 * CLI tool to encrypt any cloud catalog endpoint URL with:
 * PBKDF2-SHA256 (100k) + AES-256-GCM (with AAD) + 16-round ARX-Feistel + Fisher-Yates S-Box
 * and write the scattered ciphertext shards into www/js/vault.js.
 *
 * Usage:
 *   node tools/seal_endpoint.mjs "https://your-endpoint.example"
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { sealEndpointBundle, unsealEndpointBundle } from '../www/js/vault.js';

const url = process.argv[2] || process.env.CLOUD_ENDPOINT_URL || '';
if (!url) {
  console.error('Usage: node tools/seal_endpoint.mjs <https://endpoint-url>');
  process.exit(1);
}

const bundle = await sealEndpointBundle(url);
const verified = await unsealEndpointBundle(bundle);
if (verified !== url.trim().replace(/\/+$/, '')) {
  throw new Error('Round-trip verification failed!');
}

const vaultPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../www/js/vault.js');
const src = fs.readFileSync(vaultPath, 'utf8');
const replacement = `const SHARDS = {\n  order: ${JSON.stringify(bundle.order)},\n  kParts: ${JSON.stringify(bundle.kParts)},\n  seedMask: ${JSON.stringify(bundle.seedMask)},\n  payloadParts: ${JSON.stringify(bundle.payloadParts)},\n};`;

const updated = src.replace(/const SHARDS = \{[\s\S]*?\};/, replacement);
if (updated === src) {
  throw new Error('Failed to locate SHARDS block inside www/js/vault.js');
}
fs.writeFileSync(vaultPath, updated, 'utf8');
console.log('Sealed endpoint written cleanly to www/js/vault.js (round-trip verified).');

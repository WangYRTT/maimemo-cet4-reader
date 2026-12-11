/**
 * Multi-layer sealed endpoint vault:
 *   Layer 3: Interleaved Base64url shards across scattered segments
 *   Layer 2: Chained position mask + Dynamic Fisher-Yates S-Box + 16-round 64-bit ARX-Feistel block cipher
 *   Layer 1: PBKDF2-HMAC-SHA256 (100,000 iterations) + AES-256-GCM with AAD authentication
 *
 * Plaintext endpoint URL is only materialized in local closure memory when requested
 * and is never persisted to DOM inputs, localStorage, IndexedDB, or backup JSON.
 */

const APP_ANCHOR = 'com.maimemo.cet4reader::vault::v3';

const SHARDS = {
  order: [2,0,3,1],
  kParts: ["48JWTpbrbJZ","9GtvSUYBKoc","OlYTQq70K4","4gGef3mcoww"],
  seedMask: "5tj25D-GTbFI4lmPvVj90PrPdvAvvhFJtVu3YDpjQ3w",
  payloadParts: ["c5OTv-rIAA68LzuhPeNb-tIBv3w","aZQaa4cjV-O2aAjlvskViWyA_NO","6Zzj0pX3Xe6HWhI_HRXXfv693M","U2zOpV8N4oIZGw0fhOJmAvSbXhN"],
};

let cachedEndpointPromise = null;
let cachedPlaintext = '';

function getSubtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('当前环境不支持 WebCrypto 安全解密');
  }
  return c.subtle;
}

function getRandomBytes(len) {
  const arr = new Uint8Array(len);
  globalThis.crypto.getRandomValues(arr);
  return arr;
}

function b64uEncode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDecode(str) {
  const norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function rotl32(x, n) {
  const k = n & 31;
  return k === 0 ? x >>> 0 : ((x << k) | (x >>> (32 - k))) >>> 0;
}

function readU32BE(buf, idx) {
  return ((buf[idx] << 24) | (buf[idx + 1] << 16) | (buf[idx + 2] << 8) | buf[idx + 3]) >>> 0;
}

function writeU32BE(buf, idx, val) {
  buf[idx] = (val >>> 24) & 0xff;
  buf[idx + 1] = (val >>> 16) & 0xff;
  buf[idx + 2] = (val >>> 8) & 0xff;
  buf[idx + 3] = val & 0xff;
}

async function sha256(bytes) {
  const digest = await getSubtle().digest('SHA-256', bytes);
  return new Uint8Array(digest);
}

async function buildSBoxAndRoundKeys(seedBytes) {
  const anchorBytes = new TextEncoder().encode(APP_ANCHOR);
  const h0 = await sha256(concatBytes(seedBytes, anchorBytes));
  let s = (readU32BE(h0, 0) ^ readU32BE(h0, 4) ^ 0x6a09e667) >>> 0;
  const nextRand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
  const sbox = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) sbox[i] = i;
  for (let i = 255; i > 0; i -= 1) {
    const j = nextRand() % (i + 1);
    const tmp = sbox[i];
    sbox[i] = sbox[j];
    sbox[j] = tmp;
  }
  const invSbox = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) invSbox[sbox[i]] = i;

  const h1 = await sha256(concatBytes(h0, seedBytes));
  const roundKeys = new Uint32Array(16);
  for (let r = 0; r < 16; r += 1) {
    const off = (r * 4) % 32;
    const base = r < 8 ? h0 : h1;
    roundKeys[r] = (readU32BE(base, off) ^ Math.imul(r + 1, 0x9e3779b1)) >>> 0;
  }
  return { sbox, invSbox, roundKeys, ivMask: h1 };
}

function feistelRoundF(right, rk, r, blockIdx) {
  const mixed = (right + rk + Math.imul(blockIdx + 1, 0x85ebca6b)) >>> 0;
  return (rotl32(mixed, (r * 5 + 3) & 31) ^ Math.imul(mixed ^ 0xc2b2ae35, 0x27d4eb2f)) >>> 0;
}

function encryptLayer2(plainBytes, { sbox, roundKeys, ivMask }) {
  const headerLen = 2 + plainBytes.length;
  const paddedLen = Math.ceil(headerLen / 8) * 8;
  const buf = new Uint8Array(paddedLen);
  buf[0] = (plainBytes.length >>> 8) & 0xff;
  buf[1] = plainBytes.length & 0xff;
  buf.set(plainBytes, 2);

  for (let off = 0, bIdx = 0; off < paddedLen; off += 8, bIdx += 1) {
    let L = readU32BE(buf, off);
    let R = readU32BE(buf, off + 4);
    for (let r = 0; r < 16; r += 1) {
      const f = feistelRoundF(R, roundKeys[r], r, bIdx);
      const nextR = (L ^ f) >>> 0;
      L = R;
      R = nextR;
    }
    writeU32BE(buf, off, L);
    writeU32BE(buf, off + 4, R);
  }

  let prev = ivMask[0] ^ 0xa5;
  for (let i = 0; i < buf.length; i += 1) {
    const sub = sbox[(buf[i] ^ prev ^ ivMask[i % ivMask.length]) & 0xff];
    buf[i] = sub;
    prev = (sub + i * 17) & 0xff;
  }
  return buf;
}

function decryptLayer2(cipherBytes, { invSbox, roundKeys, ivMask }) {
  const buf = new Uint8Array(cipherBytes);
  let prev = ivMask[0] ^ 0xa5;
  for (let i = 0; i < buf.length; i += 1) {
    const cur = buf[i];
    buf[i] = (invSbox[cur] ^ prev ^ ivMask[i % ivMask.length]) & 0xff;
    prev = (cur + i * 17) & 0xff;
  }

  if (buf.length < 8 || buf.length % 8 !== 0) {
    throw new Error('加密载荷结构无效');
  }
  for (let off = 0, bIdx = 0; off < buf.length; off += 8, bIdx += 1) {
    let L = readU32BE(buf, off);
    let R = readU32BE(buf, off + 4);
    for (let r = 15; r >= 0; r -= 1) {
      const prevR = L;
      const f = feistelRoundF(prevR, roundKeys[r], r, bIdx);
      const prevL = (R ^ f) >>> 0;
      R = prevR;
      L = prevL;
    }
    writeU32BE(buf, off, L);
    writeU32BE(buf, off + 4, R);
  }

  const origLen = (buf[0] << 8) | buf[1];
  if (origLen <= 0 || 2 + origLen > buf.length) {
    throw new Error('加密载荷长度校验失败');
  }
  return buf.slice(2, 2 + origLen);
}

async function deriveAesKey(keyMaterial, salt) {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey('raw', keyMaterial, 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function unshuffleParts(parts, order) {
  const ordered = new Array(order.length);
  for (let i = 0; i < order.length; i += 1) {
    ordered[order[i]] = parts[i];
  }
  return ordered.join('');
}

function shuffleStringIntoParts(str, order) {
  const chunkLen = Math.ceil(str.length / order.length);
  const rawChunks = [];
  for (let i = 0; i < order.length; i += 1) {
    rawChunks.push(str.slice(i * chunkLen, (i + 1) * chunkLen));
  }
  return order.map((origIdx) => rawChunks[origIdx] || '');
}

export async function sealEndpointBundle(plaintextUrl) {
  const cleanUrl = String(plaintextUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/.test(cleanUrl)) {
    throw new Error('待加密 URL 必须以 http:// 或 https:// 开头');
  }
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const anchorBytes = enc.encode(APP_ANCHOR);
  const order = [2, 0, 3, 1];

  const rawKey = getRandomBytes(32);
  const seed = getRandomBytes(32);
  const salt = getRandomBytes(16);
  const iv = getRandomBytes(12);

  const keyMaterial = concatBytes(rawKey, anchorBytes);
  const aesKey = await deriveAesKey(keyMaterial, salt);
  const cipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: anchorBytes },
    aesKey,
    enc.encode(cleanUrl)
  );
  const inner = concatBytes(salt, iv, new Uint8Array(cipherBuf));
  const layer2Spec = await buildSBoxAndRoundKeys(seed);
  const armored = encryptLayer2(inner, layer2Spec);

  const anchorHash = await sha256(anchorBytes);
  const maskedKey = new Uint8Array(32);
  const maskedSeed = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    maskedKey[i] = rawKey[i] ^ anchorHash[i];
  }
  for (let i = 0; i < 32; i += 1) {
    maskedSeed[i] = seed[i] ^ anchorHash[(i + 13) % 32] ^ maskedKey[(i + 7) % 32];
  }

  return {
    order,
    kParts: shuffleStringIntoParts(b64uEncode(maskedKey), order),
    seedMask: b64uEncode(maskedSeed),
    payloadParts: shuffleStringIntoParts(b64uEncode(armored), order),
  };
}

export async function unsealEndpointBundle(bundle) {
  if (!bundle || !Array.isArray(bundle.payloadParts) || !bundle.payloadParts.some(Boolean)) {
    throw new Error('内置加密地址尚未封存');
  }
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const anchorBytes = enc.encode(APP_ANCHOR);
  const anchorHash = await sha256(anchorBytes);

  const maskedKey = b64uDecode(unshuffleParts(bundle.kParts, bundle.order));
  const maskedSeed = b64uDecode(bundle.seedMask);
  const armored = b64uDecode(unshuffleParts(bundle.payloadParts, bundle.order));

  const rawKey = new Uint8Array(32);
  const seed = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    rawKey[i] = maskedKey[i] ^ anchorHash[i];
    seed[i] = maskedSeed[i] ^ anchorHash[(i + 13) % 32] ^ maskedKey[(i + 7) % 32];
  }

  const layer2Spec = await buildSBoxAndRoundKeys(seed);
  const inner = decryptLayer2(armored, layer2Spec);
  const salt = inner.slice(0, 16);
  const iv = inner.slice(16, 28);
  const cipherAndTag = inner.slice(28);

  const aesKey = await deriveAesKey(concatBytes(rawKey, anchorBytes), salt);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: anchorBytes },
    aesKey,
    cipherAndTag
  );
  return new TextDecoder().decode(plainBuf);
}

export async function resolveDefaultCloudUrl() {
  if (cachedPlaintext) return cachedPlaintext;
  if (!cachedEndpointPromise) {
    cachedEndpointPromise = unsealEndpointBundle(SHARDS)
      .then((url) => {
        cachedPlaintext = url;
        return url;
      })
      .catch((err) => {
        cachedEndpointPromise = null;
        throw err;
      });
  }
  return cachedEndpointPromise;
}

export function sanitizeEndpointText(msg) {
  let out = String(msg || '');
  if (cachedPlaintext) {
    const escaped = cachedPlaintext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '[云端库]');
    try {
      const host = new URL(cachedPlaintext).host;
      if (host) {
        out = out.replace(new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[云端主机]');
      }
    } catch {
      // ignore
    }
  }
  return out;
}

import { SOLANA_RPC_URL, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './config.js';

const web3 = () => (typeof window !== 'undefined' ? window.solanaWeb3 : undefined);
let rpcId = 0;

/* ---------- base58 ---------- */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Encode(bytes) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out;
}

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// PublicKey | string | bytes → base58 string
function pubkeyToString(pk) {
  if (!pk) return null;
  if (typeof pk === 'string') return pk;
  if (typeof pk.toBase58 === 'function') return pk.toBase58();
  if (pk instanceof Uint8Array || Array.isArray(pk)) {
    const w = web3();
    return w?.PublicKey ? new w.PublicKey(pk).toBase58() : base58Encode(pk);
  }
  return String(pk);
}

// Normalize/validate a string pubkey (uses web3 if available)
function normalizePubkey(pk) {
  const s = pubkeyToString(pk);
  if (!s) throw new Error('Invalid public key');
  const w = web3();
  if (w?.PublicKey) {
    try { return new w.PublicKey(s).toBase58(); } catch { throw new Error(`Invalid public key: ${s}`); }
  }
  return s;
}

/* ---------- Wallet ---------- */
export function detectProvider() {
  if (typeof window === 'undefined') return null;
  return window.phantom?.solana || window.solflare || window.backpack || null;
}

export function isWalletAvailable() {
  return detectProvider() !== null;
}

export async function connect() {
  const provider = detectProvider();
  if (!provider) throw new Error('No Solana wallet detected');
  if (typeof provider.connect !== 'function') throw new Error('Wallet does not support connect');
  const res = await provider.connect();
  const pk = res?.publicKey || provider.publicKey;
  const str = pubkeyToString(pk);
  if (!str) throw new Error('Wallet did not return a public key');
  return str;
}

export async function disconnect() {
  const provider = detectProvider();
  if (provider && typeof provider.disconnect === 'function') await provider.disconnect();
}

export function onAccountChange(cb) {
  const provider = detectProvider();
  if (!provider || typeof provider.on !== 'function') return () => {};
  const handler = (pk) => cb(pk ? pubkeyToString(pk) : null);
  provider.on('accountChanged', handler);
  return () => {
    if (typeof provider.off === 'function') provider.off('accountChanged', handler);
    else if (typeof provider.removeListener === 'function') provider.removeListener('accountChanged', handler);
  };
}

export async function signMessage(message, expectedAddress) {
  const provider = detectProvider();
  if (!provider || typeof provider.signMessage !== 'function') {
    throw new Error('Wallet does not support signMessage');
  }
  if (!expectedAddress || pubkeyToString(provider.publicKey) !== expectedAddress) {
    throw new Error('Connected wallet does not match the analyzed address.');
  }
  const PublicKey = web3()?.PublicKey;
  const subtle = globalThis.crypto?.subtle;
  if (!PublicKey || !subtle) throw new Error('Ed25519 verification is unavailable in this browser.');

  const encoded = new TextEncoder().encode(message);
  const res = await provider.signMessage(encoded.slice(), 'utf8');
  if (pubkeyToString(provider.publicKey) !== expectedAddress ||
      (res?.publicKey != null && pubkeyToString(res.publicKey) !== expectedAddress)) {
    throw new Error('Signer does not match the analyzed address.');
  }
  // Phantom: {signature, publicKey}, some wallets: Uint8Array
  const sigBytes = res instanceof Uint8Array ? res : res?.signature;
  if (!sigBytes) throw new Error('Wallet returned no signature');
  const bytes = sigBytes instanceof Uint8Array ? sigBytes : new Uint8Array(sigBytes);
  let verified;
  try {
    const rawKey = new PublicKey(expectedAddress).toBytes();
    const key = await subtle.importKey('raw', rawKey, 'Ed25519', false, ['verify']);
    verified = await subtle.verify('Ed25519', key, bytes, encoded);
  } catch {
    throw new Error('Could not verify the Ed25519 signature in this browser.');
  }
  if (!verified) throw new Error('Invalid signature for the ownership message.');
  if (pubkeyToString(provider.publicKey) !== expectedAddress) {
    throw new Error('Connected wallet does not match the analyzed address.');
  }
  return {
    signature: base58Encode(bytes),
    signatureHex: toHex(bytes),
    publicKey: expectedAddress,
  };
}

/* ---------- RPC ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcOnce(method, params) {
  const res = await fetch(SOLANA_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${method} HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC ${method} error: ${json.error.message || JSON.stringify(json.error)}`);
  return json.result;
}

// One retry (after 500ms)
export async function rpc(method, params = []) {
  try {
    return await rpcOnce(method, params);
  } catch {
    await sleep(500);
    try {
      return await rpcOnce(method, params);
    } catch (err) {
      throw new Error(`RPC ${method} failed: ${err.message}`);
    }
  }
}

export async function getBalance(pubkey) {
  const result = await rpc('getBalance', [normalizePubkey(pubkey)]);
  const lamports = typeof result === 'number' ? result : result?.value ?? 0;
  return { lamports, sol: lamports / 1e9 };
}

export async function getTokenAccounts(pubkey) {
  const owner = normalizePubkey(pubkey);
  const programs = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
  const results = await Promise.all(
    programs.map((programId) =>
      rpc('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }])
        .then((r) => ({ programId, list: r?.value || [] }))
    )
  );
  const out = [];
  for (const { programId, list } of results) {
    for (const acc of list) {
      const info = acc?.account?.data?.parsed?.info;
      const ta = info?.tokenAmount;
      if (!info?.mint || !ta || ta.amount === '0') continue;
      out.push({
        mint: info.mint,
        rawAmount: String(ta.amount),
        decimals: ta.decimals,
        uiAmount: ta.uiAmount ?? (ta.uiAmountString != null ? Number(ta.uiAmountString) : null),
        programId,
        account: acc.pubkey,
      });
    }
  }
  return out;
}

export async function getMintInfo(mint) {
  const result = await rpc('getAccountInfo', [normalizePubkey(mint), { encoding: 'jsonParsed' }]);
  const info = result?.value?.data?.parsed?.info;
  if (!info || info.supply == null) return null;
  return {
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    supply: String(info.supply),
    decimals: info.decimals,
  };
}

export async function getRecentSignatures(pubkey, limit = 10) {
  const result = await rpc('getSignaturesForAddress', [normalizePubkey(pubkey), { limit }]);
  return (result || []).map((s) => ({
    signature: s.signature,
    blockTime: s.blockTime ?? null,
    err: s.err ?? null,
  }));
}

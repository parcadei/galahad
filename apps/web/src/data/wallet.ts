/**
 * Solana wallet discovery without dependencies: the Wallet Standard register handshake
 * (`wallet-standard:app-ready` / `wallet-standard:register-wallet`) plus legacy injected
 * providers (window.solflare, window.solana). Signing never broadcasts from this build.
 */

export interface StandardAccount {
  address: string;
  publicKey: Uint8Array;
  chains: readonly string[];
}

export interface StandardWallet {
  name: string;
  icon: string;
  chains: readonly string[];
  accounts: readonly StandardAccount[];
  features: Record<string, unknown>;
}

interface ConnectFeature {
  connect(input?: { silent?: boolean }): Promise<{ accounts: readonly StandardAccount[] }>;
}
interface DisconnectFeature {
  disconnect(): Promise<void>;
}
interface SignTxFeature {
  signTransaction(...inputs: Array<{ transaction: Uint8Array; account: StandardAccount; chain?: string }>): Promise<Array<{ signedTransaction: Uint8Array }>>;
}

interface LegacyProvider {
  isSolflare?: boolean;
  isPhantom?: boolean;
  publicKey?: { toString(): string } | null;
  connect(): Promise<unknown>;
  disconnect?(): Promise<void>;
}

declare global {
  interface Window {
    solflare?: LegacyProvider;
    solana?: LegacyProvider;
  }
}

export interface DetectedWallet {
  id: string;
  name: string;
  icon?: string;
  kind: 'standard' | 'legacy';
  canSign: boolean;
  wallet?: StandardWallet;
  legacy?: LegacyProvider;
}

export interface WalletSession {
  name: string;
  address: string;
  kind: 'standard' | 'legacy' | 'demo';
  detected?: DetectedWallet;
  account?: StandardAccount;
}

const registered = new Set<StandardWallet>();
const listeners = new Set<() => void>();
let started = false;

function startDiscovery() {
  if (started) return;
  started = true;
  const api = {
    register(...wallets: StandardWallet[]) {
      wallets.forEach((w) => registered.add(w));
      listeners.forEach((l) => l());
      return () => {
        wallets.forEach((w) => registered.delete(w));
        listeners.forEach((l) => l());
      };
    },
  };
  window.addEventListener('wallet-standard:register-wallet', (event) => {
    const cb = (event as CustomEvent<(a: typeof api) => void>).detail;
    if (typeof cb === 'function') cb(api);
  });
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
}

export function listWallets(): DetectedWallet[] {
  startDiscovery();
  const out: DetectedWallet[] = [];
  for (const w of registered) {
    if (!w.chains.some((c) => c.startsWith('solana:')) || !('standard:connect' in w.features)) continue;
    out.push({ id: `std:${w.name}`, name: w.name, icon: w.icon, kind: 'standard', canSign: 'solana:signTransaction' in w.features, wallet: w });
  }
  const names = new Set(out.map((w) => w.name.toLowerCase()));
  if (window.solflare?.isSolflare && !names.has('solflare')) out.push({ id: 'legacy:solflare', name: 'Solflare', kind: 'legacy', canSign: false, legacy: window.solflare });
  if (window.solana && !window.solana.isSolflare && !names.has('phantom')) {
    out.push({ id: 'legacy:solana', name: window.solana.isPhantom ? 'Phantom' : 'Injected Solana', kind: 'legacy', canSign: false, legacy: window.solana });
  }
  return out.sort((a, b) => Number(b.name === 'Solflare') - Number(a.name === 'Solflare'));
}

export function onWalletsChanged(cb: () => void) {
  startDiscovery();
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export async function connectWallet(w: DetectedWallet): Promise<WalletSession> {
  if (w.kind === 'standard' && w.wallet) {
    const { accounts } = await (w.wallet.features['standard:connect'] as ConnectFeature).connect();
    const account = accounts.find((a) => a.chains.some((c) => c.startsWith('solana:'))) ?? accounts[0];
    if (!account) throw new Error(`${w.name} returned no Solana account`);
    return { name: w.name, address: account.address, kind: 'standard', detected: w, account };
  }
  if (w.legacy) {
    await w.legacy.connect();
    const address = w.legacy.publicKey?.toString();
    if (!address) throw new Error(`${w.name} did not expose a public key`);
    return { name: w.name, address, kind: 'legacy', detected: w };
  }
  throw new Error('Unsupported wallet');
}

export async function disconnectWallet(s: WalletSession) {
  try {
    if (s.kind === 'standard' && s.detected?.wallet && 'standard:disconnect' in s.detected.wallet.features) {
      await (s.detected.wallet.features['standard:disconnect'] as DisconnectFeature).disconnect();
    } else if (s.kind === 'legacy') await s.detected?.legacy?.disconnect?.();
  } catch {
    /* wallet already gone — local session is cleared either way */
  }
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58(bytes: Uint8Array) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

function compactU16(bytes: Uint8Array, at: number): [value: number, size: number] {
  let value = 0;
  for (let size = 0; size < 3; size++) {
    const b = bytes[at + size];
    if (b === undefined) throw new Error('Truncated transaction');
    value |= (b & 0x7f) << (7 * size);
    if (!(b & 0x80)) return [value, size + 1];
  }
  throw new Error('Malformed compact-u16 length');
}

/** Fee payer of a serialized legacy or v0 transaction: the first static account key of its message. */
export function transactionFeePayer(bytes: Uint8Array): string {
  const [sigCount, sigLen] = compactU16(bytes, 0);
  let at = sigLen + sigCount * 64;
  if (at >= bytes.length) throw new Error('Truncated transaction');
  if (bytes[at] & 0x80) at += 1; // versioned-message prefix
  at += 3; // message header
  const [keyCount, keyLen] = compactU16(bytes, at);
  at += keyLen;
  if (keyCount < 1 || at + 32 > bytes.length) throw new Error('Transaction has no fee payer');
  return base58(bytes.subarray(at, at + 32));
}

/**
 * Ask the wallet to sign (never send) a serialized transaction produced by solana-bus.
 * Re-checks at signing time that the wallet still exposes the connected account and that the
 * transaction's fee payer is that exact account — a stale session or swapped payer never reaches the wallet.
 */
export async function signOnly(s: WalletSession, serializedBase64: string) {
  const wallet = s.detected?.wallet;
  const feature = wallet?.features['solana:signTransaction'] as SignTxFeature | undefined;
  if (!wallet || !feature || !s.account) throw new Error(`${s.name} does not expose solana:signTransaction`);
  const account = wallet.accounts.find((a) => a.address === s.address);
  if (!account) throw new Error(`${s.name} no longer exposes ${shortAddr(s.address)} — reconnect before signing`);
  const bytes = Uint8Array.from(atob(serializedBase64), (c) => c.charCodeAt(0));
  const payer = transactionFeePayer(bytes);
  if (payer !== s.address) throw new Error(`Fee payer ${shortAddr(payer)} does not match connected ${shortAddr(s.address)}`);
  const [out] = await feature.signTransaction({ transaction: bytes, account, chain: 'solana:mainnet' });
  if (!out?.signedTransaction) throw new Error(`${s.name} returned no signed transaction`);
  return btoa(String.fromCharCode(...out.signedTransaction));
}

export const DEMO_SESSION: WalletSession = { name: 'Demo Trader', address: 'DemoTrader1111111111111111111111111111111111', kind: 'demo' };

export const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

# Galahad

**Non-custodial Solana Perp + `$PREDICT` Crash Shield + Phoenix Reduce-Only Escape + Jito Anti-Sandwich Execution.**

Built for the **Solana Perps & Prediction Markets Hackathon** and **`$PREDICT` Spark**.

- **Live Demo (zero wallet required):** https://galahad-phi.vercel.app
- **Pitch Deck (10 slides):** [galahad-pitch-deck.pdf](./galahad-pitch-deck.pdf)
- **Solana Stack:** Helius Mainnet RPC · Phoenix Rise · `$PREDICT` pm-AMM · Pyth `PriceUpdateV2` · Jito

Galahad turns leveraged perpetual exposure — **both Long and Short** — into bounded-loss structured protection: live Phoenix Rise perps (`SOL-PERP`, `BTC-PERP`) are hedged with live `$PREDICT` pm-AMM binary strike ladders (`NO` Crash Shield floor for Longs, `YES` Squeeze Shield ceiling for Shorts, plus atomic `Range Band` spreads), backed by Phoenix reduce-only IOC escape fills (bid-side for Longs, ask-side for Shorts) and Jito 2-pass CU-tightened anti-sandwich transaction planning. Core mathematical invariants are specified and kernel-checked in Lean 4.34 (**`41 / 41` theorems**, `0 sorry`, `0 custom axioms`, `0 native_decide`), while the shipped TypeScript FP64 implementation in `packages/math-core` is validated independently by `124` Vitest tests and a Python/SciPy cross-oracle (`max error < 1.5e-14`).

---

## Why `$PREDICT` pm-AMM & Why Solana

1. **Why `$PREDICT` pm-AMM over CLOBs or constant-product AMMs:** Binary options near expiry suffer severe depth collapse on thin orderbooks and huge slippage on `x·y=k` curves (`p → 0` or `p → 1`). The `$PREDICT` pm-AMM allocates liquidity along the Gaussian density `L · φ(Φ⁻¹(p))` with `√(T − t)` time-decaying inventory risk, keeping bounded slippage across the live SOL strike ladder (`$50–$70`) while offering a **`0%` fee direct `YES ↔ NO` rail** (vs `2%` on USDC swaps) and atomic single-transaction composition with Phoenix perps.
2. **Why Solana natively:** Solana's `400 ms` slots run `30×` faster than `12 s` L1 chains, sharply reducing fast-trader stale-price skim on AMM pools (with our Lean-verified `nezlobin_tassy_slot_scaling_monotone` and `solana_400ms_lt_eth_12s_lvr_witness` integer scaling witnesses in `lean/GalahadCore/PmAmmKelly.lean`), while atomic Versioned Transactions (`<= 1,232 B` MTU) and Jito `jitodontfront` bundle planning allow multi-leg hedges and reduce-only IOC escapes to settle all-or-none in a single slot.
3. **Depth-aware UX for early `$PREDICT` pools — and how Galahad scales liquidity:** `$PREDICT` mainnet pools are currently in early launch (`25` live pools, depth `L = 0.54` to `45.20`), where LPs earn continuous `dC_t` reserve yield from time-decaying liquidity while the `2%` USDC swap fee splits `1%` protocol DAO / `1%` market creator (`0%` on direct `YES ↔ NO`). Galahad surfaces thin-pool warnings automatically on Trade & Predict instead of hiding slippage, and our **Portfolio LP Calculator** models how sharing part of Galahad's `1%` market-creator fee back with LPs complements Solana's `400 ms` stale-price advantage to help grow pools toward full-size shield depth (`~$29.3k`/pool).
4. **Judge-friendly mainnet verification (`broadcastDisabled: true`):** Anyone can click **Preview shield** with **zero wallet connected** to execute a real Solana mainnet RPC `simulateTransaction` (live compute units, program logs, and slot) — or connect Phantom / Solflare to inspect and sign transactions in `signOnly` mode without risking real mainnet funds.

---

## Architecture DAG

```mermaid
flowchart LR
  ST["packages/shared-types (Pure TS Contracts)"]
  MC["packages/math-core (FP64 Math + Guardrails)"]
  LN["lean/ (Lean 4.34.0 · 41 Theorems Long+Short + Audit Receipt)"]
  SB["packages/solana-bus (Mainnet Feeds + Tx Builders + createBusDispatch)"]
  AP["api/handler.ts (Vercel Serverless Node 22 Adapter)"]
  AS["packages/adversarial-sim (20 Arenas + Evo-CEGIS + Crucibles)"]
  WB["apps/web (React 19 + Vite Terminal · Wallet Standard signOnly)"]

  ST --> MC
  ST --> SB
  ST --> WB
  LN -. "lean_audit_receipt.json" .-> SB
  LN -. "bundled receipt copy" .-> WB
  MC --> AS
  MC --> WB
  SB --> AP
  SB --> WB
  AP --> WB
```

**Single source of truth for HTTP routes:** `packages/solana-bus/src/server.ts` exports a pure `createBusDispatch()` router consumed by both the loopback dev server (`127.0.0.1:8790`, strict loopback `Host`/`Origin` `403` guard) and the single Vercel Serverless Function `api/handler.ts` (routed via `vercel.json` `/api/:path* -> /api/handler?__path=:path*` with edge CDN caching on read feeds and `no-store` on transaction simulation/planning).

---

## Repository Structure

```text
galahad/
├── api/
│   └── handler.ts               # Vercel Serverless adapter wrapping solana-bus (edge-cached reads, no-store tx sims)
├── apps/web/
│   ├── src/
│   │   ├── views/               # Trade, Predict, Protect, Portfolio, Profile, How it works (9-step walkthrough + 4 labs)
│   │   ├── components/          # SmartTicket, TopBar, ProofSheet, GuidedTour, ShareModal, ShieldCrest3D
│   │   └── data/                # Live Solana feed adapter, Wallet Standard signOnly, Practice state, math bindings
│   └── public/                  # Static assets + bundled lean_audit_receipt.json
├── lean/
│   ├── GalahadCore/             # Lean 4.34 integer specification invariants (41 theorems, Long + Short parity, 0 sorry)
│   ├── FrozenSpecs.lean         # Frozen theorem specifications
│   ├── Audit.lean               # Axiom & zero-sorry audit gate
│   ├── AntiVacuity.lean         # Structural checks & short-parity non-vacuity witnesses
│   └── lean_audit_receipt.json  # Canonical SHA-256 verified proof receipt
├── packages/
│   ├── shared-types/            # Pure TypeScript domain & API contracts
│   ├── math-core/               # FP64 math, Crash/Squeeze Shield, pm-AMM, guardrails + 124 tests + SciPy oracle
│   ├── solana-bus/              # Mainnet Pyth, $PREDICT, Phoenix, Jito builders, router + 58 tests
│   └── adversarial-sim/         # Stress-test harnesses, historical Binance SOL tapes + 68 tests
├── package.json                 # Monorepo build, typecheck, test, and dev scripts
└── vercel.json                  # Vercel build, serverless function & /api/* rewrite config
```

---

## Live Mainnet Integrations

| Integration | Mainnet Target / Implementation | Engineering Invariants |
|---|---|---|
| **`$PREDICT` pm-AMM** | Program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` · `25` live open funded pools · 5-strike SOL ladder · USDC mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | **Honest fee model:** `200 bps` total fee on USDC legs (`100 bps` DAO + `100 bps` Creator + `0 bps` LP), `0 bps` on `YES↔NO`. LP receipts separate withdrawable reserves, residual accrual, and model-estimated LVR. Pre-creates idempotent ATAs; stages setup packets cleanly within the `1,232 B` Solana MTU. |
| **Phoenix Rise Perps** | Live `SOL-PERP` & `BTC-PERP` orderbooks + mark/funding feeds | Strict crossed-book rejection, staleness labeling, reduce-only IOC encoding (`orderFlags = 128`) with side-safe tick rounding, and finalized-slot fill reconciliation (`/api/phoenix/finalized-fill`). |
| **Pyth On-Chain Oracles** | Solana `PriceUpdateV2` pull accounts (`SOL/USD`, `BTC/USD`, `ETH/USD`) | Strict discriminator, verification-level, exponent, feed-ID, and `30 s` freshness checks (`fresh \| stale \| unavailable`). Zero fabricated fallback prices on live paths. |
| **Jito Anti-Sandwich & CU Tightener** | 8 canonical off-curve mainnet tip accounts · 9 regional Block Engine URLs · `jitodontfront111111111111111111111111111111` | Immutable read-only non-signer `jitodontfront` injection, 2-pass CU tightening (`1.4M` probe → `1.10×` tight limit), EV-capped wash-proof `tip_floor` clamp, ALT tip-account guard, and `<= 128` writable-account local priority fee clamping. |
| **Wallet & Safety Boundary** | Wallet Standard (Phantom / Solflare) `signOnly` inspection | **Zero auto-broadcast (`broadcastDisabled: true`).** All `/api/tx/simulate` and `/api/tx/jito-plan` calls return unsigned `VersionedTransaction` payloads (`all-zero` signature slots) verified via `simulateTransaction` only. Extra JSON keys (e.g. `send: true`, `broadcast: true`) are strictly rejected with HTTP `400`. |
| **Cross-Venue Feeds** | Polymarket, Kalshi, Deribit | Per-venue timeout & circuit isolation so upstream `500`s or timeouts degrade individual `FeedHealth` entries to `unavailable` without breaking `/api/snapshot`. |

---

## Formal Verification & Test Evidence

| Verification Layer | Verified Result | Artifact / Source |
|---|---|---|
| **Lean 4.34.0 Specification Invariants** | **`41 / 41` integer model theorems kernel-checked** (Long + Short parity on Exit-Width & funding-strike boundaries, Dutch-book coherence, Farkas weak duality, Proof-of-Close interval soundness) · `0 sorry` · `0 custom axioms` · `0 native_decide` · `warningAsError = true` · `autoImplicit = false` · axioms strictly `{propext, Classical.choice, Quot.sound}` · SHA-256 `0420a787eadb13f8761f447f221811ea57adbd29060c6547e8c07e14f8b2cb3d`. *(Note: Lean checks integer specification models; shipped TypeScript floats are verified separately below.)* | `lean/lean_audit_receipt.json`, `lean/GalahadCore/*.lean`, `lean/FrozenSpecs.lean`, `lean/Audit.lean`, `lean/AntiVacuity.lean` |
| **FP64 Math & Numerical Cross-Oracle** | **`124 / 124` `math-core` Vitest tests** + **Python/SciPy FP64 cross-oracle** (`max error < 1.5e-14`) covering pm-AMM pricing, Crash/Squeeze Shield payoffs, Kelly caps, Exit Safety, Proof of Close, and Flow Guard | `packages/math-core/tests/`, `packages/math-core/tests/cross_verify_python.py` |
| **Mainnet Bus, Builders & Safety Boundary** | **`58 / 58` `solana-bus` Vitest tests** covering live Pyth `PriceUpdateV2`, `$PREDICT` pool decoding, Phoenix reduce-only IOC encoding, Jito `jitodontfront` + 2-pass CU tightener, loopback/CORS guards, and `broadcastDisabled: true` enforcement | `packages/solana-bus/tests/` |
| **Deterministic Stress-Test Harnesses** | **`68 / 68` `adversarial-sim` Vitest tests** + real historical Binance `SOL/USDT` crash/squeeze/daily tapes (`1,000` daily bars + `1s` crash/squeeze windows) for scenario stress testing | `packages/adversarial-sim/src/`, `packages/adversarial-sim/data/`, `packages/adversarial-sim/tests/` |

---

## API Surface (Shared by Local Loopback & Vercel `/api/*`)

| Endpoint | Method | Vercel Edge `Cache-Control` | Purpose |
|---|---|---|---|
| `/api/snapshot` | `GET` | `public, s-maxage=3, stale-while-revalidate=5` | Unified live Pyth, `$PREDICT`, Phoenix, cross-venue quotes & feed health |
| `/api/health` | `GET` | `public, s-maxage=3, stale-while-revalidate=5` | RPC slot + per-feed freshness summary |
| `/api/predict/pools` | `GET` | `public, s-maxage=3, stale-while-revalidate=5` | Decoded live `$PREDICT` pm-AMM market pools |
| `/api/phoenix/book` | `GET` | `public, s-maxage=3, stale-while-revalidate=5` | Live Phoenix `SOL-PERP` & `BTC-PERP` books + funding |
| `/api/jito/telemetry` | `GET` | `public, s-maxage=3, stale-while-revalidate=5` | Live Jito `tip_floor`, 8 tip accounts, `jitodontfront`, local priority fees |
| `/api/lean-receipt` | `GET` | `public, s-maxage=60, stale-while-revalidate=300` | Canonical schema-verified `lean/lean_audit_receipt.json` bytes |
| `/api/phoenix/finalized-fill` | `GET` | `no-store` | Finalized-slot reduce-only fill reconciliation by owner & signature |
| `/api/tx/simulate` | `POST` | `no-store` | Unsigned `$PREDICT` swap / Range Weld / LP or Phoenix IOC RPC simulation |
| `/api/tx/jito-plan` | `POST` | `no-store` | 2-pass CU-tightened unsigned Jito bundle plan (`broadcastDisabled: true`) |

All error responses (`400`, `404`, `405`, `502`, `503`) return `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. `POST` endpoints enforce `Content-Type: application/json` and a strict `16 KiB` body cap.

---

## Local Run & Verification Commands

Requires **Node.js `22.x`** (`v22.13+`).

### 1. Run Locally (Solana Bus + Web Terminal)

```bash
# Terminal 1 — Live Solana Mainnet loopback bus (http://127.0.0.1:8790)
npm run dev:bus

# Terminal 2 — React + Vite terminal (http://127.0.0.1:5173)
npm run dev:web
```

### 2. Build & Typecheck Everything (Including Vercel `api/handler.ts`)

```bash
npm run build
npm run typecheck
```

### 3. Run All 250 Vitest Tests

```bash
# Full monorepo test suite (124 math-core + 58 solana-bus + 68 adversarial-sim)
npm test

# Individual packages
npm --prefix packages/math-core test
npm --prefix packages/solana-bus test
npm --prefix packages/adversarial-sim test
```

### 4. Python / SciPy Numerical Cross-Oracle (`math-core`)

```bash
npm --prefix packages/math-core run build
packages/math-core/.venv/bin/python packages/math-core/tests/cross_verify_python.py
```

### 5. Lean 4.34.0 Specification Invariant & Audit Receipt Verification

```bash
cd lean
lake build
lake env lean Audit.lean
lake env lean AntiVacuity.lean
shasum -a 256 lean_audit_receipt.json
# Expected: 0420a787eadb13f8761f447f221811ea57adbd29060c6547e8c07e14f8b2cb3d
```

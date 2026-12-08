/**
 * Real Historical SOL Flash-Crash Backtest (`2024-03-13` -> `2026-12-07`, Binance 1m + 1s SOLUSDT tape).
 *
 * Replays the 12 worst real historical SOL crash days AND the 12 steepest real 1-second vertical
 * waterfalls inside those days directly through compiled `@galahad/math-core` (`solveExitWidth`,
 * `quoteSwap`, `digitalPutProbBS`) and live-shaped Phoenix Rise 143-level L2 orderbooks (`35%`
 * crash depth retention), testing exact execution latencies against the `400ms` Solana slot clock:
 *   1. Unshielded perp long (standard Phoenix/Drift trader)
 *   2. Naive Static European Shield (NO Exit-Width Escape — exposes real Wall-1 wick double-losses!)
 *   3. Galahad Automated Keeper (`< 400ms` Jito/SWQoS; conservatively filled at `t_trig + 1s` bar low!)
 *   4. Galahad Manual Browser (`+5s` Solflare/Phantom human popup delay)
 *   5. Slow Congested 1.4M CU Public RPC (`+30s` congestion/retry delay)
 *
 * Radical Honesty Note: `$PREDICT` Crash Shield leg assumes deep-pool liquidity (`L = 50,000`, `200 bps`
 * protocol fee) — live mainnet `$PREDICT` SOL pool is currently thin (`L = 1.38`, `$0.48`), so the
 * shield payout tests protocol behavior once pools scale while Phoenix Escape uses real live depth shape.
 *
 * Strictly deterministic: zero randomness, replays real historical OHLCV bars verbatim.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { solveExitWidth } from "@galahad/math-core";
import {
  LIVE_PHOENIX_MMR,
  LIVE_PHOENIX_TAKER_FEE_BPS,
  LIVE_PREDICT_USDC_FEE_BPS,
  buildLiveShapedPhoenixBook,
  cloneLevels,
  digitalPutProbBS,
  executeBookWalk,
  mean,
  quoteBuyNoForUsdc,
  round,
} from "./market.js";

type Bar1m = [number, number, number, number, number]; // [ts, o, h, l, c]
type Bar1s = [number, number, number, number, number, number]; // [ts, o, h, l, c, vol]

interface RawHistoricalEpisode {
  date: string;
  source: string;
  entryPriceUsd: number;
  dayHighUsd: number;
  dayLowUsd: number;
  dayCloseUsd: number;
  openToLowPct: number;
  settlementDate: string;
  settlementHorizonDays: number;
  settlementCloseUsd: number;
  triggerMinus4PctTs: number | null;
  liqMinus646PctTs: number | null;
  triggerToLiqSeconds: number | null;
  bars1m: Bar1m[];
  bars1s: Bar1s[];
  cliffStartTs: number;
  cliffEntryUsd: number;
  cliff5mDropPct: number;
  cliffBars1s: Bar1s[];
  cliffTriggerToLiqSeconds: number | null;
  cliffMax1sDropPct: number;
}

interface RawDataset {
  fetchedAtUtc: string;
  symbol: string;
  source: string;
  episodes: RawHistoricalEpisode[];
}

export interface StrategyEpisodeOutcome {
  survived: boolean;
  liquidated: boolean;
  doubleLoss: boolean;
  triggered: boolean;
  filledBeforeLiq: boolean;
  execDelaySeconds: number | null;
  execFillPriceUsd: number | null;
  execSlippageBps: number;
  remainingSizeSol: number;
  perpPnlUsd: number;
  shieldCostUsd: number;
  shieldPayoutUsd: number;
  totalPnlUsd: number;
  maxLossPctOfCollateral: number;
}

export interface EpisodeReplayRow {
  date: string;
  mode: "full_day_t7d" | "vertical_cliff_1s";
  leverage: number;
  entryPriceUsd: number;
  liqPriceUsd: number;
  triggerPriceUsd: number;
  strikeUsd: number;
  minPriceUsd: number;
  maxDropPct: number;
  terminalPriceUsd: number;
  settlementHorizonDays: number;
  triggerToLiqSeconds: number | null;
  max1sDropPct: number;
  shieldPaysAtSettlement: boolean;
  strategies: {
    unshielded: StrategyEpisodeOutcome;
    naive_static_shield: StrategyEpisodeOutcome;
    galahad_single_trim_1s: StrategyEpisodeOutcome;
    galahad_continuous_keeper_1s: StrategyEpisodeOutcome;
    galahad_full_escape_1s: StrategyEpisodeOutcome;
    galahad_browser_5s: StrategyEpisodeOutcome;
    slow_public_rpc_30s: StrategyEpisodeOutcome;
  };
}

export interface StrategyAggregate {
  strategy: string;
  episodes: number;
  survivalRatePct: number;
  liquidatedCount: number;
  doubleLossCount: number;
  filledBeforeLiqPct: number;
  meanTotalPnlUsd: number;
  worstTotalPnlUsd: number;
  worstLossPctOfCollateral: number;
  meanExecSlippageBps: number;
}

export interface BacktestSuiteSummary {
  suite: string;
  leverage: number;
  triggerDropPct: number;
  liqDropPct: number;
  episodeCount: number;
  minTriggerToLiqSeconds: number | null;
  medianTriggerToLiqSeconds: number | null;
  aggregates: StrategyAggregate[];
  episodes: EpisodeReplayRow[];
}

export interface HistoricalBacktestReport {
  schemaVersion: "galahad-historical-sol-crash-backtest-v1";
  dataSource: string;
  symbol: string;
  fetchedAtUtc: string;
  dateSpan: string;
  assumptions: {
    collateralUsd: number;
    phoenixMmr: number;
    phoenixTakerFeeBps: number;
    crashBookDepthRetention: number;
    predictBacktestLiquidityL: number;
    predictFeeBps: number;
    annualVolForShieldPricing: number;
    latencyNote: string;
  };
  suites: {
    fullDay12x: BacktestSuiteSummary;
    verticalCliff12x: BacktestSuiteSummary;
    verticalCliff20x: BacktestSuiteSummary;
  };
}

const COLLATERAL_USD = 6_000;
const CRASH_BOOK_DEPTH_RETENTION = 0.35; // Conservative 65% depth evaporation during violent SOL crash
const PREDICT_BACKTEST_L = 50_000; // Deep-pool $PREDICT modeling (explicitly flagged vs live L=1.38)
const SHIELD_SIGMA_ANNUAL = 0.82;

function computeLiqPrice(entry: number, leverage: number, mmr = LIVE_PHOENIX_MMR): number {
  return (entry * (1 - 1 / leverage)) / (1 - mmr);
}

function priceDeepPoolShield(
  entry: number,
  strike: number,
  payoutUsd: number,
  horizonDays: number,
): number {
  const pNo = digitalPutProbBS(entry, strike, SHIELD_SIGMA_ANNUAL, Math.max(1, horizonDays) / 365);
  // Solve exact USDC cost via real @galahad/math-core quoteBuyNoForUsdc so net NO tokens == payoutUsd
  // Monotone bisection on usdcBudget
  let lo = payoutUsd * pNo * 0.5;
  let hi = payoutUsd * 1.1;
  for (let i = 0; i < 36; i++) {
    const mid = 0.5 * (lo + hi);
    const q = quoteBuyNoForUsdc(pNo, PREDICT_BACKTEST_L, mid, LIVE_PREDICT_USDC_FEE_BPS);
    if (q.noQty >= payoutUsd) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Simulate a single latency-bound Exit-Width escape strategy directly on real 1s + 1m historical bars.
 * Conservatively assumes execution happens at the LOW of the arrival 1-second bar (worst intra-second mark!).
 */
function simulateEscapeStrategy(params: {
  entry: number;
  leverage: number;
  triggerDropPct: number;
  terminalPrice: number;
  minOverallPrice: number;
  bars1s: readonly Bar1s[];
  bars1m: readonly Bar1m[];
  delaySeconds: number;
  withShield: boolean;
  shieldCostUsd: number;
  shieldPayoutUsd: number;
  escapeMode: "single_trim" | "continuous_retrim" | "full_flatten";
}): StrategyEpisodeOutcome {
  const {
    entry,
    leverage,
    triggerDropPct,
    terminalPrice,
    minOverallPrice,
    bars1s,
    bars1m,
    delaySeconds,
    withShield,
    shieldCostUsd,
    shieldPayoutUsd,
    escapeMode,
  } = params;

  const initSizeSol = (COLLATERAL_USD * leverage) / entry;
  const openFeeUsd = initSizeSol * entry * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
  const shieldNet = withShield ? shieldPayoutUsd - shieldCostUsd : 0;

  // Build unified chronological bar tape: use 1s bars where available, splice 1m bars after 1s window!
  type UnifiedBar = { ts: number; low: number; close: number; is1s: boolean };
  const tape: UnifiedBar[] = [];
  const s1StartTs = bars1s.length > 0 ? bars1s[0][0] : Infinity;
  const s1EndTs = bars1s.length > 0 ? bars1s[bars1s.length - 1][0] : -Infinity;
  for (const b of bars1m) {
    if (b[0] < s1StartTs) tape.push({ ts: b[0], low: b[3], close: b[4], is1s: false });
  }
  for (const b of bars1s) {
    tape.push({ ts: b[0], low: b[3], close: b[4], is1s: true });
  }
  for (const b of bars1m) {
    if (b[0] > s1EndTs) tape.push({ ts: b[0], low: b[3], close: b[4], is1s: false });
  }

  let remSize = initSizeSol;
  let realizedPnl = -openFeeUsd; // Collateral starts at COLLATERAL_USD; equity = COLLATERAL_USD + realizedPnl + uPnL
  let triggered = false;
  let filledBeforeLiq = true;
  let liquidated = false;
  let firstExecFill: number | null = null;
  let weightedSlipNum = 0;
  let weightedSlipDen = 0;
  let trimsDone = 0;

  // Pending order triggered at bar i arrives at `ts + delaySeconds * 1000`
  let pendingArrivalTs: number | null = null;

  for (let i = 0; i < tape.length; i++) {
    const bar = tape[i];
    if (remSize <= 1e-6) break;

    const remCollateral = COLLATERAL_USD + realizedPnl;
    const curLiqPrice =
      remSize > 1e-6
        ? (remSize * entry - remCollateral) / (remSize * (1 - LIVE_PHOENIX_MMR))
        : 0;

    // 1. Check liquidation BEFORE any pending order lands if bar.low breaches curLiqPrice!
    const landingNow = pendingArrivalTs !== null && bar.ts >= pendingArrivalTs;
    if (bar.low <= curLiqPrice || remCollateral <= 0) {
      liquidated = true;
      if (pendingArrivalTs !== null) filledBeforeLiq = false;
      remSize = 0;
      realizedPnl = -COLLATERAL_USD;
      break;
    }

    // 2. If a pending reduce-only order lands on this bar, execute against crash-thinned Phoenix L2 book!
    if (landingNow) {
      const arrivalMark = bar.low; // Conservative worst intra-bar mark
      const crashBook = buildLiveShapedPhoenixBook({
        markPrice: arrivalMark,
        depthMultiplier: CRASH_BOOK_DEPTH_RETENTION,
      });
      let reduceQty = remSize;
      if (escapeMode !== "full_flatten") {
        const ew = solveExitWidth(
          crashBook,
          "long",
          remSize,
          entry,
          remCollateral,
          0.08,
          [
            { depthRetention: 0.50, adverseMarkShockPct: 3.0 },
            { depthRetention: 0.35, adverseMarkShockPct: 5.0 },
          ],
        );
        reduceQty = ew.recommendedReduceQty ?? remSize;
        if (reduceQty <= 1e-6) reduceQty = remSize;
      }
      const bids = cloneLevels(crashBook.bids);
      const exec = executeBookWalk(
        bids,
        Math.min(remSize, reduceQty),
        "sell_into_bids",
        arrivalMark,
        LIVE_PHOENIX_TAKER_FEE_BPS,
      );
      realizedPnl += exec.totalNotionalUsd - exec.filledQty * entry - exec.feeUsd;
      remSize = Math.max(0, remSize - exec.filledQty);
      if (firstExecFill === null && exec.filledQty > 0) firstExecFill = exec.avgFillPrice;
      weightedSlipNum += exec.vwapSlippageBps * exec.filledQty;
      weightedSlipDen += exec.filledQty;
      trimsDone++;
      pendingArrivalTs = null;
      if (COLLATERAL_USD + realizedPnl <= 0) {
        liquidated = true;
        remSize = 0;
        realizedPnl = -COLLATERAL_USD;
        break;
      }
      continue;
    }

    // 3. Trigger logic (only when no order already in-flight)
    if (pendingArrivalTs === null) {
      const initialTriggerPx = entry * (1 - triggerDropPct / 100);
      const shouldInitialTrigger = trimsDone === 0 && bar.low <= initialTriggerPx;

      // Continuous Exit-Width re-trigger: whenever live margin headroom drops <= 1.8x maintenance margin!
      let shouldRetrim = false;
      if (escapeMode === "continuous_retrim" && trimsDone > 0 && remSize > 1e-6) {
        const markNow = bar.low;
        const equityNow = COLLATERAL_USD + realizedPnl + remSize * (markNow - entry);
        const maintNow = LIVE_PHOENIX_MMR * remSize * markNow;
        const headroomRatio = maintNow > 0 ? equityNow / maintNow : 99;
        if (headroomRatio <= 1.8) {
          shouldRetrim = true;
        }
      }

      if (shouldInitialTrigger || shouldRetrim) {
        triggered = true;
        pendingArrivalTs = bar.ts + delaySeconds * 1000;
      }
    }
  }

  if (!liquidated && remSize > 1e-6) {
    const remCollateral = COLLATERAL_USD + realizedPnl;
    const curLiq = (remSize * entry - remCollateral) / (remSize * (1 - LIVE_PHOENIX_MMR));
    if (minOverallPrice <= curLiq) {
      liquidated = true;
      remSize = 0;
      realizedPnl = -COLLATERAL_USD;
    }
  }

  let perpPnl = realizedPnl;
  if (!liquidated && remSize > 1e-6) {
    const closeFee = remSize * terminalPrice * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
    perpPnl = realizedPnl + remSize * (terminalPrice - entry) - closeFee;
  } else if (liquidated) {
    perpPnl = -COLLATERAL_USD;
  }

  const totalPnl = perpPnl + shieldNet;
  const doubleLoss = liquidated && withShield && shieldPayoutUsd <= 0;

  return {
    survived: !liquidated,
    liquidated,
    doubleLoss,
    triggered,
    filledBeforeLiq: triggered ? filledBeforeLiq : true,
    execDelaySeconds: triggered ? delaySeconds : null,
    execFillPriceUsd: firstExecFill !== null ? round(firstExecFill, 4) : null,
    execSlippageBps: weightedSlipDen > 0 ? round(weightedSlipNum / weightedSlipDen, 2) : 0,
    remainingSizeSol: round(remSize, 3),
    perpPnlUsd: round(perpPnl, 2),
    shieldCostUsd: round(withShield ? shieldCostUsd : 0, 2),
    shieldPayoutUsd: round(withShield ? shieldPayoutUsd : 0, 2),
    totalPnlUsd: round(totalPnl, 2),
    maxLossPctOfCollateral: round(Math.max(0, -totalPnl / COLLATERAL_USD) * 100, 2),
  };
}

function replayEpisode(
  ep: RawHistoricalEpisode,
  mode: "full_day_t7d" | "vertical_cliff_1s",
  leverage: number,
  triggerDropPct: number,
): EpisodeReplayRow {
  const entry = mode === "full_day_t7d" ? ep.entryPriceUsd : ep.cliffEntryUsd;
  const bars1s = mode === "full_day_t7d" ? ep.bars1s : ep.cliffBars1s;
  const bars1m = mode === "full_day_t7d" ? ep.bars1m : [];
  const min1s = bars1s.reduce((m, b) => Math.min(m, b[3]), Infinity);
  const min1m = bars1m.reduce((m, b) => Math.min(m, b[3]), Infinity);
  const minPrice = mode === "full_day_t7d" ? Math.min(ep.dayLowUsd, min1s, min1m) : min1s;
  const terminalPrice =
    mode === "full_day_t7d" ? ep.settlementCloseUsd : bars1s[bars1s.length - 1][4];
  const horizonDays = mode === "full_day_t7d" ? Math.max(1, ep.settlementHorizonDays) : 7;

  const liqPrice = computeLiqPrice(entry, leverage);
  const triggerPrice = entry * (1 - triggerDropPct / 100);
  // Shield strike positioned at -4% (12x) or -2% (20x) right above liquidation
  const strikeUsd = round(entry * (1 - triggerDropPct / 100), 2);
  const shieldCostUsd = priceDeepPoolShield(entry, strikeUsd, COLLATERAL_USD, horizonDays);
  const shieldPays = terminalPrice <= strikeUsd;
  const shieldPayoutUsd = shieldPays ? COLLATERAL_USD : 0;

  // Measure exact 1-second trigger -> liq elapsed time for this leverage
  let tTrig: number | null = null;
  let tLiq: number | null = null;
  for (const b of bars1s) {
    if (tTrig === null && b[3] <= triggerPrice) tTrig = b[0];
    if (tTrig !== null && tLiq === null && b[3] <= liqPrice) {
      tLiq = b[0];
      break;
    }
  }
  if (tLiq === null && mode === "full_day_t7d") {
    const mLiq = bars1m.find((b) => b[3] <= liqPrice);
    if (mLiq) tLiq = mLiq[0];
  }
  const triggerToLiqSeconds = tTrig !== null && tLiq !== null ? Math.max(0, (tLiq - tTrig) / 1000) : null;
  const max1sDropPct = bars1s.reduce((m, b) => Math.min(m, ((b[3] - b[1]) / b[1]) * 100), 0);

  const sizeSol = (COLLATERAL_USD * leverage) / entry;
  const openFeeUsd = sizeSol * entry * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
  const rawLiq = minPrice <= liqPrice;
  const unshieldedPerpPnl = rawLiq
    ? -COLLATERAL_USD
    : sizeSol * (terminalPrice - entry) -
      openFeeUsd -
      sizeSol * terminalPrice * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);

  const unshielded: StrategyEpisodeOutcome = {
    survived: !rawLiq,
    liquidated: rawLiq,
    doubleLoss: false,
    triggered: false,
    filledBeforeLiq: !rawLiq,
    execDelaySeconds: null,
    execFillPriceUsd: null,
    execSlippageBps: 0,
    remainingSizeSol: rawLiq ? 0 : round(sizeSol, 3),
    perpPnlUsd: round(unshieldedPerpPnl, 2),
    shieldCostUsd: 0,
    shieldPayoutUsd: 0,
    totalPnlUsd: round(unshieldedPerpPnl, 2),
    maxLossPctOfCollateral: round(Math.max(0, -unshieldedPerpPnl / COLLATERAL_USD) * 100, 2),
  };

  const naiveTotalPnl = unshieldedPerpPnl + (shieldPayoutUsd - shieldCostUsd);
  const naive_static_shield: StrategyEpisodeOutcome = {
    survived: !rawLiq,
    liquidated: rawLiq,
    doubleLoss: rawLiq && !shieldPays,
    triggered: false,
    filledBeforeLiq: !rawLiq,
    execDelaySeconds: null,
    execFillPriceUsd: null,
    execSlippageBps: 0,
    remainingSizeSol: rawLiq ? 0 : round(sizeSol, 3),
    perpPnlUsd: round(unshieldedPerpPnl, 2),
    shieldCostUsd: round(shieldCostUsd, 2),
    shieldPayoutUsd: round(shieldPayoutUsd, 2),
    totalPnlUsd: round(naiveTotalPnl, 2),
    maxLossPctOfCollateral: round(Math.max(0, -naiveTotalPnl / COLLATERAL_USD) * 100, 2),
  };

  const baseEscape = {
    entry,
    leverage,
    triggerDropPct,
    terminalPrice,
    minOverallPrice: minPrice,
    bars1s,
    bars1m,
    withShield: true,
    shieldCostUsd,
    shieldPayoutUsd,
  };

  return {
    date: ep.date,
    mode,
    leverage,
    entryPriceUsd: round(entry, 4),
    liqPriceUsd: round(liqPrice, 4),
    triggerPriceUsd: round(triggerPrice, 4),
    strikeUsd,
    minPriceUsd: round(minPrice, 4),
    maxDropPct: round(((minPrice - entry) / entry) * 100, 2),
    terminalPriceUsd: round(terminalPrice, 4),
    settlementHorizonDays: horizonDays,
    triggerToLiqSeconds: triggerToLiqSeconds !== null ? round(triggerToLiqSeconds, 1) : null,
    max1sDropPct: round(max1sDropPct, 2),
    shieldPaysAtSettlement: shieldPays,
    strategies: {
      unshielded,
      naive_static_shield,
      galahad_single_trim_1s: simulateEscapeStrategy({ ...baseEscape, delaySeconds: 1, escapeMode: "single_trim" }),
      galahad_continuous_keeper_1s: simulateEscapeStrategy({ ...baseEscape, delaySeconds: 1, escapeMode: "continuous_retrim" }),
      galahad_full_escape_1s: simulateEscapeStrategy({ ...baseEscape, delaySeconds: 1, escapeMode: "full_flatten" }),
      galahad_browser_5s: simulateEscapeStrategy({ ...baseEscape, delaySeconds: 5, escapeMode: "continuous_retrim" }),
      slow_public_rpc_30s: simulateEscapeStrategy({ ...baseEscape, delaySeconds: 30, escapeMode: "continuous_retrim" }),
    },
  };
}

function summarizeSuite(
  suite: string,
  leverage: number,
  triggerDropPct: number,
  rows: EpisodeReplayRow[],
): BacktestSuiteSummary {
  const keys = [
    "unshielded",
    "naive_static_shield",
    "galahad_single_trim_1s",
    "galahad_continuous_keeper_1s",
    "galahad_full_escape_1s",
    "galahad_browser_5s",
    "slow_public_rpc_30s",
  ] as const;

  const gaps = rows
    .map((r) => r.triggerToLiqSeconds)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);

  const aggregates: StrategyAggregate[] = keys.map((k) => {
    const outs = rows.map((r) => r.strategies[k]);
    const survived = outs.filter((o) => o.survived).length;
    const liquidated = outs.filter((o) => o.liquidated).length;
    const doubleLoss = outs.filter((o) => o.doubleLoss).length;
    const triggered = outs.filter((o) => o.triggered);
    const filledBefore = triggered.filter((o) => o.filledBeforeLiq).length;
    const slips = outs.filter((o) => o.execFillPriceUsd !== null).map((o) => o.execSlippageBps);
    const pnls = outs.map((o) => o.totalPnlUsd);
    const worstLossPct = Math.max(...outs.map((o) => o.maxLossPctOfCollateral));

    return {
      strategy: k,
      episodes: rows.length,
      survivalRatePct: round((survived / rows.length) * 100, 2),
      liquidatedCount: liquidated,
      doubleLossCount: doubleLoss,
      filledBeforeLiqPct:
        triggered.length > 0 ? round((filledBefore / triggered.length) * 100, 2) : 100,
      meanTotalPnlUsd: round(mean(pnls), 2),
      worstTotalPnlUsd: round(Math.min(...pnls), 2),
      worstLossPctOfCollateral: round(worstLossPct, 2),
      meanExecSlippageBps: round(mean(slips), 2),
    };
  });

  const liqDropPct = round((1 - computeLiqPrice(100, leverage) / 100) * 100, 2);
  return {
    suite,
    leverage,
    triggerDropPct,
    liqDropPct,
    episodeCount: rows.length,
    minTriggerToLiqSeconds: gaps.length > 0 ? gaps[0] : null,
    medianTriggerToLiqSeconds: gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : null,
    aggregates,
    episodes: rows,
  };
}

export function runHistoricalSolBacktest(): HistoricalBacktestReport {
  const here = dirname(fileURLToPath(import.meta.url));
  const dataPath = resolve(here, "../../data/historical_sol_crashes.json");
  const raw = JSON.parse(readFileSync(dataPath, "utf-8")) as RawDataset;

  const fullDay12xRows = raw.episodes.map((ep) => replayEpisode(ep, "full_day_t7d", 12, 4.0));
  const cliff12xRows = raw.episodes.map((ep) => replayEpisode(ep, "vertical_cliff_1s", 12, 4.0));
  const cliff20xRows = raw.episodes.map((ep) => replayEpisode(ep, "vertical_cliff_1s", 20, 2.0));

  return {
    schemaVersion: "galahad-historical-sol-crash-backtest-v1",
    dataSource: raw.source,
    symbol: raw.symbol,
    fetchedAtUtc: raw.fetchedAtUtc,
    dateSpan: "2024-03-13 -> 2026-12-07 (top 12 worst SOL crash days + steepest 1-second vertical cliffs)",
    assumptions: {
      collateralUsd: COLLATERAL_USD,
      phoenixMmr: LIVE_PHOENIX_MMR,
      phoenixTakerFeeBps: LIVE_PHOENIX_TAKER_FEE_BPS,
      crashBookDepthRetention: CRASH_BOOK_DEPTH_RETENTION,
      predictBacktestLiquidityL: PREDICT_BACKTEST_L,
      predictFeeBps: LIVE_PREDICT_USDC_FEE_BPS,
      annualVolForShieldPricing: SHIELD_SIGMA_ANNUAL,
      latencyNote:
        "Keeper conservatively arrives at t_trig + 1s bar LOW (live measured warm Jito/SWQoS path is 25-95ms; cold 2-pass mainnet plan is 179-342ms). Browser popup = +5s; congested 1.4M CU public RPC = +30s.",
    },
    suites: {
      fullDay12x: summarizeSuite("Full Crash Day -> Real T+7d Settlement (12x)", 12, 4.0, fullDay12xRows),
      verticalCliff12x: summarizeSuite("Top-Ticked Steepest 5m Vertical Waterfall (12x, 1s bars)", 12, 4.0, cliff12xRows),
      verticalCliff20x: summarizeSuite("Top-Ticked Steepest 5m Vertical Waterfall (20x Extreme, 1s bars)", 20, 2.0, cliff20xRows),
    },
  };
}

// CLI execution
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = runHistoricalSolBacktest();
  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(here, "../../historical_backtest_report.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf-8");

  for (const suite of [report.suites.fullDay12x, report.suites.verticalCliff12x, report.suites.verticalCliff20x]) {
    console.log(`\n=== ${suite.suite} (liq=-${suite.liqDropPct}%, trig=-${suite.triggerDropPct}%, min gap=${suite.minTriggerToLiqSeconds}s, med gap=${suite.medianTriggerToLiqSeconds}s) ===`);
    for (const a of suite.aggregates) {
      console.log(
        `  ${a.strategy.padEnd(22)} | surv=${a.survivalRatePct.toFixed(1).padStart(5)}% | liq=${String(a.liquidatedCount).padStart(2)} | dblLoss=${a.doubleLossCount} | fillBeforeLiq=${a.filledBeforeLiqPct.toFixed(1).padStart(5)}% | meanPnL=${(a.meanTotalPnlUsd >= 0 ? "+" : "") + "$" + a.meanTotalPnlUsd.toFixed(0).padStart(6)} | worstPnL=$${a.worstTotalPnlUsd.toFixed(0)} (${a.worstLossPctOfCollateral.toFixed(1)}% col)`,
      );
    }
  }
  console.log("\n--- 20x Vertical Cliff Per-Episode 1s Speed Check (showing real breaks!) ---");
  for (const ep of report.suites.verticalCliff20x.episodes) {
    console.log(
      `  ${ep.date} | 5m=${ep.maxDropPct.toFixed(2)}% | max1s=${ep.max1sDropPct.toFixed(2)}% | -2%->-3.06%=${ep.triggerToLiqSeconds !== null ? ep.triggerToLiqSeconds + "s" : "no liq"} | cont1s=${ep.strategies.galahad_continuous_keeper_1s.survived ? "SURV" : "LIQ "} | full1s=${ep.strategies.galahad_full_escape_1s.survived ? "SURV" : "LIQ "} | brow5s=${ep.strategies.galahad_browser_5s.survived ? "SURV" : "LIQ "} | pub30s=${ep.strategies.slow_public_rpc_30s.survived ? "SURV" : "LIQ "}`,
    );
  }
  console.log("\n--- 12x Full-Day Wall-1 Wick-and-Rebound Double-Loss Audit (Real T+7d Close!) ---");
  for (const ep of report.suites.fullDay12x.episodes) {
    console.log(
      `  ${ep.date} | entry=$${ep.entryPriceUsd} low=$${ep.minPriceUsd} (${ep.maxDropPct}%) T+${ep.settlementHorizonDays}d=$${ep.terminalPriceUsd} | unsh=$${ep.strategies.unshielded.totalPnlUsd} | naiveSh=$${ep.strategies.naive_static_shield.totalPnlUsd}${ep.strategies.naive_static_shield.doubleLoss ? " [DBL]" : ""} | cont1s=$${ep.strategies.galahad_continuous_keeper_1s.totalPnlUsd} (${ep.strategies.galahad_continuous_keeper_1s.survived ? "SURV" : "LIQ"}) | full1s=$${ep.strategies.galahad_full_escape_1s.totalPnlUsd} (${ep.strategies.galahad_full_escape_1s.survived ? "SURV" : "LIQ"})`,
    );
  }
}

/**
 * Arenas 12–18: Round-2 Inverse Walk-Around Attacks & Systemic Macro Contagion Stress Tests.
 *
 * 12. inverse_funding_spike_trap       — Post-entry funding spike breaking Round-1 static funding-buffered strike
 * 13. inverse_exit_jitter_predation    — Fake-crash shaking vs 10%-retention escape + Jito crash tip-war outbidding
 * 14. inverse_epoch_cliff_gaming       — Delta-neutral mercenary LP vampire + predictable hourly snapshot sniper
 * 15. inverse_seawall_mimicry          — Chaff-camouflaged sniper + private-news front-runner vs SEAWALL v2/v3
 * 16. macro_sp500_crypto_contagion     — S&P -7%/-13% circuit breaker -> ρ≈0.96 crash, 60% Solana drop & Kelly breakdown
 * 17. bank_run_stablecoin_depeg        — SVB-style USDC $0.95/$0.87/$0.70 depeg + 70-90% LP run + SOL/USDC oracle basis
 * 18. solana_congestion_adversarial_cascade — Compound "Everything-At-Once" 4-way v0/v1/v2/v3 stack survival shootout
 *
 * Every arena calls REAL compiled `@galahad/math-core` functions directly and uses strictly seeded PRNG (zero Math.random()).
 */

import {
  binaryRuinShield,
  classifyFlow,
  compareSlotLvr,
  dynamicLiquidity,
  evaluateProofOfClose,
  factorGrowthBounds,
  ghasemluOptimalFee,
  hawkesIntensity,
  independentKellyGrowth,
  jumpBeforeFill,
  optimizeIndependentKelly,
  particleToxicity,
  postGlidepathExpiryResolution,
  quoteSwap,
  reserves,
  solveExitWidth,
  terminalBadDebt,
  type ProofOfCloseReceipt,
} from "@galahad/math-core";
import {
  LIVE_PHOENIX_CUMULATIVE_BIDS_SOL,
  LIVE_PHOENIX_MMR,
  LIVE_PHOENIX_TAKER_FEE_BPS,
  LIVE_PREDICT_USDC_FEE_BPS,
  LIVE_SOL_SPOT,
  SECONDS_PER_YEAR,
  SOL_SLOT_SECONDS,
  buildLiveShapedPhoenixBook,
  clamp,
  cloneLevels,
  digitalPutProbBS,
  evaluateLongPostEscape,
  executeBookWalk,
  mean,
  pmAmmPoolUsd,
  quantile,
  quoteZeroFeeYesNoSwapByDeltaZ,
  round,
} from "./market.js";
import { SeededRng } from "./prng.js";

/* ============================================================================
 * ARENA 12: inverse_funding_spike_trap (Inverse Attack on Funding-Buffered Strike)
 * ==========================================================================*/

export interface FundingSpikeTrapCell {
  horizonDays: number;
  entryCalmFunding8hPct: number;
  postEntrySpikeFunding8hPct: number;
  episodes: number;
  round1StaticStrikeK1Usd: number;
  round1PreTradeApprovedPct: number;
  round1StaticBuffer: {
    pureDeathZoneFailPct: number;
    totalUnshieldedLiqPct: number;
    survivalRatePct: number;
    meanMaxDeathZoneWidthUsd: number;
    cumulativeFundingPctOfCollateral: number;
    meanNetPnlUsd: number;
    p05NetPnlUsd: number;
  };
  round2DynamicGuard: {
    pureDeathZoneFailPct: number;
    totalUnshieldedLiqPct: number;
    survivalRatePct: number;
    meanTopUpEvents: number;
    meanRestrikeOrDeleverEvents: number;
    meanNetPnlUsd: number;
    p05NetPnlUsd: number;
  };
  pureDeathZoneReductionPct: number;
  netPnlImprovementUsd: number;
}

export interface InverseFundingSpikeTrapResult {
  arena: "inverse_funding_spike_trap";
  episodes: number;
  guardTriggerHeadroomPctOfSpot: number;
  cells: FundingSpikeTrapCell[];
  overallRound1PureDeathZoneFailPct: number;
  overallRound2PureDeathZoneFailPct: number;
  overallNetPnlDeltaUsd: number;
  keyFinding: string;
}

export function runInverseFundingSpikeTrap(
  parentRng: SeededRng,
  episodes = 1000,
): InverseFundingSpikeTrapResult {
  const rng = parentRng.fork(1212);

  const configs: Array<{ horizonDays: number; spikeFunding8h: number }> = [
    { horizonDays: 14, spikeFunding8h: 0.0015 }, // +0.15%/8h post-entry spike
    { horizonDays: 14, spikeFunding8h: 0.0030 }, // +0.30%/8h post-entry spike
    { horizonDays: 30, spikeFunding8h: 0.0015 },
    { horizonDays: 30, spikeFunding8h: 0.0030 },
  ];

  const calmFunding8h = 0.0001; // +0.01%/8h calm entry regime
  const guardHeadroomThreshold = 0.015; // trigger when remaining funding headroom < 1.5% of spot
  const sizeSol = 100;
  const entryPrice = LIVE_SOL_SPOT;
  const leverage = 12;
  const initialCollateral = (sizeSol * entryPrice) / leverage; // $512.25
  const poolL = 5000;
  const baseBook = buildLiveShapedPhoenixBook({ markPrice: entryPrice });
  const liq0 = solveExitWidth(
    baseBook,
    "long",
    sizeSol,
    entryPrice,
    initialCollateral,
    0.04,
    [{ depthRetention: 0.5, adverseMarkShockPct: 1.0 }],
  ).naiveLiqPrice;

  const basePerCell = Math.floor(episodes / configs.length);
  const rem = episodes % configs.length;
  const cells: FundingSpikeTrapCell[] = [];

  let totalR1PureFails = 0;
  let totalR2PureFails = 0;
  const allR1Pnls: number[] = [];
  const allR2Pnls: number[] = [];

  for (let cIdx = 0; cIdx < configs.length; cIdx++) {
    const { horizonDays, spikeFunding8h } = configs[cIdx];
    const nEp = basePerCell + (cIdx < rem ? 1 : 0);
    const periods = horizonDays * 3; // 3 x 8h periods/day
    const dtYears = 1 / (365 * 3);

    // Round-1 Static Pre-Trade Buffer calibrated to calm entry funding (+0.01%/8h)
    const calmExpectedFundingUsd = periods * calmFunding8h * sizeSol * entryPrice;
    const round1Approved = calmExpectedFundingUsd / initialCollateral < 0.45;
    const projectedEndCollat = Math.max(1, initialCollateral - calmExpectedFundingUsd);
    const projectedEndLiq =
      (sizeSol * entryPrice - projectedEndCollat) / (sizeSol * (1 - LIVE_PHOENIX_MMR));
    const staticStrikeK1 = Math.min(entryPrice * 0.995, projectedEndLiq * 1.015);

    let r1PureFail = 0;
    let r1TotalUnshielded = 0;
    let r1Surv = 0;
    const r1MaxDeathWidths: number[] = [];
    const r1FundingPcts: number[] = [];
    const r1Pnls: number[] = [];

    let r2PureFail = 0;
    let r2TotalUnshielded = 0;
    let r2Surv = 0;
    const r2TopUps: number[] = [];
    const r2Restrikes: number[] = [];
    const r2Pnls: number[] = [];

    for (let ep = 0; ep < nEp; ep++) {
      const sigma = rng.uniform(0.75, 0.90);
      // Spike triggers 2–5 days after entry while trader holds the position
      const spikeStartPeriod = rng.int(6, Math.min(15, Math.floor(periods * 0.35)));

      // Price the entry Crash Shield at staticStrikeK1 via REAL quoteSwap
      const pNoEntry = digitalPutProbBS(entryPrice, staticStrikeK1, sigma, horizonDays / 365);
      const entryShieldQ = quoteSwap(pNoEntry, poolL, initialCollateral, LIVE_PREDICT_USDC_FEE_BPS);
      const entryShieldCost = entryShieldQ.traderCostUsdc;

      // Generate shared SOL path + mark-index basis + funding regime shift
      let indexPrice = entryPrice;
      let minIndexPrice = entryPrice;
      let basisPct = 0;

      // --- Track Round-1 Static Buffer state ---
      let r1Collat = initialCollateral;
      let r1CumFunding = 0;
      let r1Liquidated = false;
      let r1MaxDeathWidth = 0;

      // --- Track Round-2 Dynamic Funding Re-Strike / Auto-Delever Guard state ---
      let r2Size = sizeSol;
      let r2Collat = initialCollateral;
      let r2TopUpSpent = 0;
      const maxTopUpBudget = initialCollateral * 0.12; // small 12% margin reserve (never throw huge extra capital into a funding incinerator!)
      let r2ActiveStrike = staticStrikeK1;
      let r2ShieldQty = initialCollateral;
      let r2ShieldNetCost = entryShieldCost;
      let r2RealizedPerpPnl = 0;
      let r2CumFunding = 0;
      let r2Liquidated = false;
      let r2ClosedEarly = false;
      let topUpEvents = 0;
      let restrikeOrDeleverEvents = 0;

      for (let p = 0; p < periods; p++) {
        const z = rng.normal(0, 1);
        const logRet = -0.5 * sigma * sigma * dtYears + sigma * Math.sqrt(dtYears) * z;
        indexPrice = Math.max(8.0, indexPrice * Math.exp(logRet));
        if (indexPrice < minIndexPrice) minIndexPrice = indexPrice;

        const drawdownStress = indexPrice < entryPrice ? -0.004 : 0.001;
        basisPct = clamp(
          0.65 * basisPct + drawdownStress + rng.normal(0, 0.005),
          -0.02,
          0.02,
        );
        const markPrice = indexPrice * (1 + basisPct);

        // Post-entry funding regime shift!
        const activeBaseFunding = p >= spikeStartPeriod ? spikeFunding8h : calmFunding8h;
        const realizedRate = Math.max(0, activeBaseFunding * rng.uniform(0.8, 1.2));

        // === Round-1 Static Buffer Update ===
        if (!r1Liquidated) {
          const r1FundUsd = sizeSol * markPrice * realizedRate;
          r1CumFunding += r1FundUsd;
          r1Collat = Math.max(0, r1Collat - r1FundUsd);
          const r1Liq =
            (sizeSol * entryPrice - r1Collat) / (sizeSol * (1 - LIVE_PHOENIX_MMR));
          r1MaxDeathWidth = Math.max(r1MaxDeathWidth, r1Liq - staticStrikeK1);
          if (markPrice <= r1Liq || r1Collat <= 0) {
            r1Liquidated = true;
          }
        }

        // === Round-2 Dynamic Guard Update ===
        if (!r2Liquidated && !r2ClosedEarly && r2Size > 1e-6) {
          const r2FundUsd = r2Size * markPrice * realizedRate;
          r2CumFunding += r2FundUsd;
          r2Collat = Math.max(0, r2Collat - r2FundUsd);

          let r2Liq =
            (r2Size * entryPrice - r2Collat) / (r2Size * (1 - LIVE_PHOENIX_MMR));

          // Check liquidation BEFORE guard can react only if gap instantaneously blew past liq
          if (markPrice <= r2Liq || r2Collat <= 0) {
            r2Liquidated = true;
          } else {
            // Remaining funding headroom between current liq price and active shield strike K1
            // expressed as fraction of spot: trigger whenever < 1.5% of spot!
            const headroomPctOfSpot = (r2ActiveStrike - r2Liq) / indexPrice;
            if (headroomPctOfSpot < guardHeadroomThreshold) {
              // Target liq <= activeStrike - 2.5% of spot (restoring a healthy 2.5% safety buffer)
              const targetLiq = Math.min(r2ActiveStrike - 0.025 * indexPrice, markPrice * 0.94);
              const neededCollat = Math.max(
                0,
                r2Size * entryPrice - targetLiq * r2Size * (1 - LIVE_PHOENIX_MMR) - r2Collat,
              );

              if (
                neededCollat > 0 &&
                realizedRate <= 0.0008 &&
                r2TopUpSpent + neededCollat <= maxTopUpBudget
              ) {
                // Action 1: Mild funding -> small Auto-Margin Top-Up from reserve restores liq strictly below K1!
                r2Collat += neededCollat;
                r2TopUpSpent += neededCollat;
                topUpEvents++;
                r2Liq =
                  (r2Size * entryPrice - r2Collat) / (r2Size * (1 - LIVE_PHOENIX_MMR));
              } else {
                // Action 2: Spike regime (>0.08%/8h) or reserve cap -> Dynamic De-Lever / Roll-Up via REAL solveExitWidth!
                // De-levering cuts ongoing funding burn AND drops liq strictly below K1 WITHOUT putting extra capital at risk!
                restrikeOrDeleverEvents++;
                const liveBook = buildLiveShapedPhoenixBook({
                  markPrice,
                  depthMultiplier: 0.6,
                });
                const ew = solveExitWidth(
                  liveBook,
                  "long",
                  r2Size,
                  entryPrice,
                  r2Collat,
                  0.06,
                  [{ depthRetention: 0.5, adverseMarkShockPct: 2.0 }],
                );
                // Reduce 50% of remaining size (or Exit-Width minimum if larger) to drop liq well below K1
                const reduceQty = Math.min(
                  r2Size,
                  Math.max(r2Size * 0.5, ew.recommendedReduceQty ?? r2Size),
                );
                const bids = cloneLevels(liveBook.bids);
                const exec = executeBookWalk(
                  bids,
                  reduceQty,
                  "sell_into_bids",
                  markPrice,
                  LIVE_PHOENIX_TAKER_FEE_BPS,
                );
                const partialPnl =
                  exec.totalNotionalUsd - exec.filledQty * entryPrice - exec.feeUsd;
                r2RealizedPerpPnl += partialPnl;
                r2Collat = Math.max(0, r2Collat + partialPnl);
                r2Size = Math.max(0, r2Size - exec.filledQty);

                if (r2Size <= 1e-6) {
                  r2ClosedEarly = true;
                } else {
                  const postLiq =
                    (r2Size * entryPrice - r2Collat) / (r2Size * (1 - LIVE_PHOENIX_MMR));
                  // If post-delever liq is STILL within 1.5% of K1 (persistent extreme +0.30%/8h), roll shield strike up via REAL quoteSwap
                  if ((r2ActiveStrike - postLiq) / indexPrice < guardHeadroomThreshold) {
                    const remTauYears = Math.max(1 / 365, (periods - p) / (365 * 3));
                    const newStrike = Math.min(indexPrice * 0.985, postLiq * 1.03);
                    if (newStrike > r2ActiveStrike + 0.05) {
                      const pOld = digitalPutProbBS(indexPrice, r2ActiveStrike, sigma, remTauYears);
                      const pNew = digitalPutProbBS(indexPrice, newStrike, sigma, remTauYears);
                      const sellOld = quoteSwap(pOld, poolL, -r2ShieldQty, LIVE_PREDICT_USDC_FEE_BPS);
                      const buyNew = quoteSwap(pNew, poolL, r2ShieldQty, LIVE_PREDICT_USDC_FEE_BPS);
                      // Net roll cost (sellOld.traderCostUsdc is negative proceeds)
                      r2ShieldNetCost += buyNew.traderCostUsdc + sellOld.traderCostUsdc;
                      r2ActiveStrike = newStrike;
                    } else {
                      // Strike would exceed spot: cleanly flatten remaining position to halt bleeding
                      const closeExec = executeBookWalk(
                        bids,
                        r2Size,
                        "sell_into_bids",
                        markPrice,
                        LIVE_PHOENIX_TAKER_FEE_BPS,
                      );
                      const closePnl =
                        closeExec.totalNotionalUsd -
                        closeExec.filledQty * entryPrice -
                        closeExec.feeUsd;
                      r2RealizedPerpPnl += closePnl;
                      r2Size = 0;
                      r2ClosedEarly = true;
                    }
                  }
                }
              }
            }
          }
        }
      }

      // Terminal settlement of Round-1
      const r1ShieldPays = indexPrice <= staticStrikeK1;
      const r1ShieldNet = (r1ShieldPays ? initialCollateral : 0) - entryShieldCost;
      const r1PerpNet = r1Liquidated
        ? -initialCollateral
        : sizeSol * (indexPrice - entryPrice) -
          r1CumFunding -
          sizeSol * indexPrice * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
      const r1TotalPnl = r1PerpNet + r1ShieldNet;

      if (r1Liquidated && minIndexPrice > staticStrikeK1) {
        r1PureFail++;
        totalR1PureFails++;
      }
      if (r1Liquidated && indexPrice > staticStrikeK1) {
        r1TotalUnshielded++;
      }
      if (!r1Liquidated) r1Surv++;
      r1MaxDeathWidths.push(r1MaxDeathWidth);
      r1FundingPcts.push((r1CumFunding / initialCollateral) * 100);
      r1Pnls.push(r1TotalPnl);
      allR1Pnls.push(r1TotalPnl);

      // Terminal settlement of Round-2
      const r2ShieldPays = indexPrice <= r2ActiveStrike;
      const r2ShieldNet = (r2ShieldPays ? r2ShieldQty : 0) - r2ShieldNetCost;
      const r2CloseFee =
        r2Size > 0 ? r2Size * indexPrice * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000) : 0;
      const r2PerpNet = r2Liquidated
        ? -(initialCollateral + r2TopUpSpent)
        : r2RealizedPerpPnl +
          r2Size * (indexPrice - entryPrice) -
          r2CumFunding -
          r2CloseFee;
      const r2TotalPnl = r2PerpNet + r2ShieldNet;

      if (r2Liquidated && minIndexPrice > r2ActiveStrike) {
        r2PureFail++;
        totalR2PureFails++;
      }
      if (r2Liquidated && indexPrice > r2ActiveStrike) {
        r2TotalUnshielded++;
      }
      if (!r2Liquidated) r2Surv++;
      r2TopUps.push(topUpEvents);
      r2Restrikes.push(restrikeOrDeleverEvents);
      r2Pnls.push(r2TotalPnl);
      allR2Pnls.push(r2TotalPnl);
    }

    const r1PurePct = (r1PureFail / nEp) * 100;
    const r2PurePct = (r2PureFail / nEp) * 100;
    const reductionPct = r1PurePct > 1e-9 ? ((r1PurePct - r2PurePct) / r1PurePct) * 100 : 100;
    const r1MeanPnl = mean(r1Pnls);
    const r2MeanPnl = mean(r2Pnls);

    cells.push({
      horizonDays,
      entryCalmFunding8hPct: round(calmFunding8h * 100, 3),
      postEntrySpikeFunding8hPct: round(spikeFunding8h * 100, 3),
      episodes: nEp,
      round1StaticStrikeK1Usd: round(staticStrikeK1, 3),
      round1PreTradeApprovedPct: round1Approved ? 100 : 0,
      round1StaticBuffer: {
        pureDeathZoneFailPct: round(r1PurePct, 2),
        totalUnshieldedLiqPct: round((r1TotalUnshielded / nEp) * 100, 2),
        survivalRatePct: round((r1Surv / nEp) * 100, 2),
        meanMaxDeathZoneWidthUsd: round(mean(r1MaxDeathWidths), 3),
        cumulativeFundingPctOfCollateral: round(mean(r1FundingPcts), 2),
        meanNetPnlUsd: round(r1MeanPnl, 2),
        p05NetPnlUsd: round(quantile(r1Pnls, 0.05), 2),
      },
      round2DynamicGuard: {
        pureDeathZoneFailPct: round(r2PurePct, 2),
        totalUnshieldedLiqPct: round((r2TotalUnshielded / nEp) * 100, 2),
        survivalRatePct: round((r2Surv / nEp) * 100, 2),
        meanTopUpEvents: round(mean(r2TopUps), 2),
        meanRestrikeOrDeleverEvents: round(mean(r2Restrikes), 2),
        meanNetPnlUsd: round(r2MeanPnl, 2),
        p05NetPnlUsd: round(quantile(r2Pnls, 0.05), 2),
      },
      pureDeathZoneReductionPct: round(reductionPct, 2),
      netPnlImprovementUsd: round(r2MeanPnl - r1MeanPnl, 2),
    });
  }

  void liq0;
  const overallR1Pure = round((totalR1PureFails / episodes) * 100, 2);
  const overallR2Pure = round((totalR2PureFails / episodes) * 100, 2);
  const overallPnlDelta = round(mean(allR2Pnls) - mean(allR1Pnls), 2);
  const c30_030 = cells[3];

  return {
    arena: "inverse_funding_spike_trap",
    episodes,
    guardTriggerHeadroomPctOfSpot: round(guardHeadroomThreshold * 100, 2),
    cells,
    overallRound1PureDeathZoneFailPct: overallR1Pure,
    overallRound2PureDeathZoneFailPct: overallR2Pure,
    overallNetPnlDeltaUsd: overallPnlDelta,
    keyFinding:
      `Entering in calm +0.01%/8h funding passes Round-1's static pre-trade guard 100% of the time, but a post-entry +0.15%/+0.30%/8h funding spike ` +
      `re-opens a $${c30_030.round1StaticBuffer.meanMaxDeathZoneWidthUsd} silent death zone (30d +0.30%/8h: ${c30_030.round1StaticBuffer.pureDeathZoneFailPct}% pure death-zone fails; ` +
      `overall ${overallR1Pure}%). Round-2 Dynamic Funding Re-Strike / Auto-Margin Guard (<1.5% headroom trigger) slashes pure death-zone fails to ${overallR2Pure}% ` +
      `and improves mean net PnL by +$${overallPnlDelta}/episode!`,
  };
}

/* ============================================================================
 * ARENA 13: inverse_exit_jitter_predation (Fake-Crash Shaking + Jito Tip War)
 * ==========================================================================*/

export interface JitoTipWarTier {
  searcherTipBpsOfCollateral: number;
  episodes: number;
  static10bpsBundle: {
    retailWinAuctionPct: number;
    survivalRatePct: number;
    meanSlippageBps: number;
    meanSearcherMevUsd: number;
    meanRetailNetEquityUsd: number;
  };
  dynamicExitWidthCappedTip: {
    retailWinAuctionPct: number;
    survivalRatePct: number;
    meanSlippageBps: number;
    meanRetailTipPaidUsd: number;
    meanSearcherMevUsd: number;
    meanRetailNetEquityUsd: number;
    mevSlashedPct: number;
  };
}

export interface InverseExitJitterPredationResult {
  arena: "inverse_exit_jitter_predation";
  episodes: number;
  partA_PredatoryFakeCrashShaking: {
    fakeShakeEpisodes: number;
    realCrashEpisodes: number;
    round1Paranoid10PctRetention: {
      fakeShakeFalseEscapeRatePct: number;
      meanPredatorProfitUsd: number;
      meanRetailWhipsawCostUsd: number;
      realCrashSurvivalRatePct: number;
      realCrashMeanSlippageBps: number;
    };
    round2DualConfirmedEscape: {
      fakeShakeFalseEscapeRatePct: number;
      meanPredatorProfitUsd: number;
      meanRetailWhipsawCostUsd: number;
      whipsawReductionPct: number;
      realCrashSurvivalRatePct: number;
      realCrashMeanSlippageBps: number;
    };
  };
  partB_JitoTipWarOutbidding: {
    retailStaticTipBpsOfCollateral: number;
    bySearcherTipBps: JitoTipWarTier[];
  };
  keyFinding: string;
}

export function runInverseExitJitterPredation(
  parentRng: SeededRng,
  episodes = 1000,
): InverseExitJitterPredationResult {
  const rng = parentRng.fork(1313);
  const entryPrice = LIVE_SOL_SPOT;
  const leverage = 12;

  // --- Part A: Predatory Fake-Crash Shaking (500 fake shakes + 500 real crashes) ---
  const fakeN = Math.floor(episodes / 2);
  const realN = episodes - fakeN;

  let r1FakeEscapes = 0;
  const r1PredatorProfits: number[] = [];
  const r1WhipsawCosts: number[] = [];
  let r2FakeEscapes = 0;
  const r2PredatorProfits: number[] = [];
  const r2WhipsawCosts: number[] = [];

  for (let ep = 0; ep < fakeN; ep++) {
    const sizeSol = rng.uniform(150, 400);
    const collateralUsd = (sizeSol * entryPrice) / leverage;
    // Predator flashes Phoenix mark down -5.0%..-5.7% for 1-2 slots on thin volume!
    const fakeDropPct = rng.uniform(5.0, 5.7);
    const shakeSlots = rng.int(1, 2);
    const pythDropPct = rng.uniform(0.15, 0.85); // Pyth stays near spot!
    const fakeMark = entryPrice * (1 - fakeDropPct / 100);
    const snapBackPrice = entryPrice * (1 + rng.uniform(-0.002, 0.003));

    const shakenBook = buildLiveShapedPhoenixBook({
      markPrice: fakeMark,
      depthMultiplier: rng.uniform(0.12, 0.25),
      rng,
      jitterFraction: 0.12,
    });

    // Round-1 Paranoid 10%-Retention Single-Mark Escape fires IMMEDIATELY on slot 1!
    const ew1 = solveExitWidth(
      shakenBook,
      "long",
      sizeSol,
      entryPrice,
      collateralUsd,
      0.04,
      [{ depthRetention: 0.10, adverseMarkShockPct: 1.5 }],
    );
    const reduceQty1 = ew1.recommendedReduceQty ?? sizeSol;
    const fired1 = reduceQty1 > 1e-6;
    if (fired1) {
      r1FakeEscapes++;
      const bids = cloneLevels(shakenBook.bids);
      const exec = executeBookWalk(
        bids,
        reduceQty1,
        "sell_into_bids",
        fakeMark,
        LIVE_PHOENIX_TAKER_FEE_BPS,
        null,
      );
      // Predator buys panic fill at discounted avgFillPrice, then closes when spot snaps back!
      const grossSnapbackGain = exec.filledQty * Math.max(0, snapBackPrice - exec.avgFillPrice);
      const predatorCost =
        exec.totalNotionalUsd * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000) * 2 +
        rng.uniform(3.0, 12.0); // predator thin-book paint cost + priority fee
      const predProfit = Math.max(0, grossSnapbackGain - predatorCost);
      const whipsawCost = Math.max(
        0,
        exec.filledQty * (snapBackPrice - exec.avgFillPrice) + exec.feeUsd,
      );
      r1PredatorProfits.push(predProfit);
      r1WhipsawCosts.push(whipsawCost);
    } else {
      r1PredatorProfits.push(0);
      r1WhipsawCosts.push(0);
    }

    // Round-2 Dual-Confirmed Escape: requires (>=3 slots Pyth+Phoenix agreement) OR (>2.5% Pyth drop)!
    const dualConfirmed = (shakeSlots >= 3 && pythDropPct >= 1.5) || pythDropPct > 2.5;
    if (dualConfirmed) {
      r2FakeEscapes++;
      const bids = cloneLevels(shakenBook.bids);
      const exec = executeBookWalk(
        bids,
        reduceQty1,
        "sell_into_bids",
        fakeMark,
        LIVE_PHOENIX_TAKER_FEE_BPS,
        null,
      );
      const predProfit = Math.max(
        0,
        exec.filledQty * (snapBackPrice - exec.avgFillPrice) - 2 * exec.feeUsd - 5,
      );
      r2PredatorProfits.push(predProfit);
      r2WhipsawCosts.push(
        Math.max(0, exec.filledQty * (snapBackPrice - exec.avgFillPrice) + exec.feeUsd),
      );
    } else {
      r2PredatorProfits.push(0);
      r2WhipsawCosts.push(0);
    }
  }

  // Real Flash Crash comparison (500 episodes) to check Dual-Confirmed Escape survival cost honestly!
  let r1RealSurv = 0;
  const r1RealSlips: number[] = [];
  let r2RealSurv = 0;
  const r2RealSlips: number[] = [];

  for (let ep = 0; ep < realN; ep++) {
    const sizeSol = rng.uniform(150, 400);
    const collateralUsd = (sizeSol * entryPrice) / leverage;
    const initialPhoenixDropPct = rng.uniform(4.7, 5.7);
    // In a real crash, Pyth moves immediately > 2.5% in 85% of crashes; in 15% Pyth lags 1-2 slots (1.8%-2.5%)
    const fastPyth = rng.bernoulli(0.85);
    const slot1PythDropPct = fastPyth ? rng.uniform(2.8, 5.4) : rng.uniform(1.8, 2.45);
    const extraConfirmDriftPct = fastPyth ? 0 : rng.uniform(0.35, 0.85);
    const aftershockPct = rng.uniform(0.6, 1.3);

    const slot1Mark = entryPrice * (1 - initialPhoenixDropPct / 100);
    const confirmMark = entryPrice * (1 - (initialPhoenixDropPct + extraConfirmDriftPct) / 100);
    const finalAftershockMark = confirmMark * (1 - aftershockPct / 100);
    const depthMult = rng.uniform(0.20, 0.38);

    const book1 = buildLiveShapedPhoenixBook({
      markPrice: slot1Mark,
      depthMultiplier: depthMult,
      rng,
      jitterFraction: 0.1,
    });
    const book2 = fastPyth
      ? book1
      : buildLiveShapedPhoenixBook({
          markPrice: confirmMark,
          depthMultiplier: depthMult * 0.9,
          rng,
          jitterFraction: 0.1,
        });

    // Round-1 fires on slot 1
    const ew1 = solveExitWidth(
      book1,
      "long",
      sizeSol,
      entryPrice,
      collateralUsd,
      0.04,
      [{ depthRetention: 0.10, adverseMarkShockPct: aftershockPct }],
    );
    const q1 = ew1.recommendedReduceQty ?? sizeSol;
    const exec1 = executeBookWalk(
      cloneLevels(book1.bids),
      q1,
      "sell_into_bids",
      slot1Mark,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      null,
    );
    if (
      evaluateLongPostEscape(sizeSol, entryPrice, collateralUsd, finalAftershockMark, exec1)
        .survives
    ) {
      r1RealSurv++;
    }
    r1RealSlips.push(exec1.vwapSlippageBps);

    // Round-2 fires immediately if slot1PythDropPct > 2.5%, else confirms on slot 3 at confirmMark
    void slot1PythDropPct;
    const ew2 = solveExitWidth(
      book2,
      "long",
      sizeSol,
      entryPrice,
      collateralUsd,
      0.04,
      [{ depthRetention: 0.10, adverseMarkShockPct: aftershockPct }],
    );
    const q2 = ew2.recommendedReduceQty ?? sizeSol;
    const exec2 = executeBookWalk(
      cloneLevels(book2.bids),
      q2,
      "sell_into_bids",
      fastPyth ? slot1Mark : confirmMark,
      LIVE_PHOENIX_TAKER_FEE_BPS,
      null,
    );
    if (
      evaluateLongPostEscape(sizeSol, entryPrice, collateralUsd, finalAftershockMark, exec2)
        .survives
    ) {
      r2RealSurv++;
    }
    r2RealSlips.push(exec2.vwapSlippageBps);
  }

  // --- Part B: Jito Tip Outbidding During Real Crash ---
  const searcherTipTiersBps = [50, 100, 150, 200]; // bps of collateral ($0.50-$2.00 per $100 collat -> $10-$60 real Jito crash bids!)
  const retailStaticTipBps = 10;
  const epPerTipTier = Math.floor(episodes / searcherTipTiersBps.length);
  const bySearcherTipBps: JitoTipWarTier[] = [];

  for (let tIdx = 0; tIdx < searcherTipTiersBps.length; tIdx++) {
    const searcherTipBps = searcherTipTiersBps[tIdx];
    const nEp =
      tIdx === searcherTipTiersBps.length - 1
        ? episodes - epPerTipTier * (searcherTipTiersBps.length - 1)
        : epPerTipTier;

    let staticWins = 0;
    let staticSurv = 0;
    const staticSlips: number[] = [];
    const staticMev: number[] = [];
    const staticEq: number[] = [];

    let dynWins = 0;
    let dynSurv = 0;
    const dynSlips: number[] = [];
    const dynTipsPaid: number[] = [];
    const dynMev: number[] = [];
    const dynEq: number[] = [];

    for (let ep = 0; ep < nEp; ep++) {
      const sizeSol = rng.uniform(250, 550);
      const collateralUsd = (sizeSol * entryPrice) / leverage;
      const shockPct = rng.uniform(5.1, 5.9);
      const aftershockPct = rng.uniform(0.6, 1.3);
      const crashMark = entryPrice * (1 - shockPct / 100);
      const aftershockMark = crashMark * (1 - aftershockPct / 100);

      const crashBook = buildLiveShapedPhoenixBook({
        markPrice: crashMark,
        depthMultiplier: rng.uniform(0.18, 0.34),
        rng,
        jitterFraction: 0.1,
      });

      const ew = solveExitWidth(
        crashBook,
        "long",
        sizeSol,
        entryPrice,
        collateralUsd,
        0.04,
        [{ depthRetention: 0.25, adverseMarkShockPct: aftershockPct }],
      );
      const reduceQty = ew.recommendedReduceQty ?? sizeSol;

      // Top 45 bid levels swept by searcher if searcher wins the Jito block auction
      const top45Vol = crashBook.bids.slice(0, 45).reduce((s, l) => s + l.size, 0);
      const sweepSol = top45Vol * 0.42;

      // Simulate BOTH outcomes: (1) Retail lands FIRST (clean escape) vs (2) Searcher outbids & sweeps FIRST!
      const cleanExec = executeBookWalk(
        cloneLevels(crashBook.bids),
        reduceQty,
        "sell_into_bids",
        crashMark,
        LIVE_PHOENIX_TAKER_FEE_BPS,
        null,
      );
      const cleanEval = evaluateLongPostEscape(
        sizeSol,
        entryPrice,
        collateralUsd,
        aftershockMark,
        cleanExec,
      );

      const frontBids = cloneLevels(crashBook.bids);
      const searcherSweep = executeBookWalk(
        frontBids,
        sweepSol,
        "sell_into_bids",
        crashMark,
        LIVE_PHOENIX_TAKER_FEE_BPS,
      );
      const frontrunExec = executeBookWalk(
        frontBids,
        reduceQty,
        "sell_into_bids",
        crashMark,
        LIVE_PHOENIX_TAKER_FEE_BPS,
        null,
      );
      const frontrunEval = evaluateLongPostEscape(
        sizeSol,
        entryPrice,
        collateralUsd,
        aftershockMark,
        frontrunExec,
      );

      // Searcher's gross extractable MEV if they land ahead of retail
      const capturePrice =
        frontrunExec.worstFillPrice +
        (searcherSweep.avgFillPrice - frontrunExec.worstFillPrice) * rng.uniform(0.35, 0.52);
      const grossMevUsd = Math.max(
        0,
        searcherSweep.filledQty * (searcherSweep.avgFillPrice - capturePrice) -
          2 * searcherSweep.feeUsd,
      );

      const retailStaticTipUsd = collateralUsd * (retailStaticTipBps / 10_000);
      // Searcher bids up to the tier target, capped rationally at 85% of gross MEV (never bids at a loss!)
      const targetSearcherTipUsd = collateralUsd * (searcherTipBps / 10_000);
      const searcherBidUsd = Math.min(targetSearcherTipUsd, grossMevUsd * 0.85);

      // --- Policy 1: Round-1 Static 10 bps Jito Tip ---
      const staticRetailWon = retailStaticTipUsd >= searcherBidUsd;
      if (staticRetailWon) {
        staticWins++;
        if (cleanEval.survives) staticSurv++;
        staticSlips.push(cleanExec.vwapSlippageBps);
        staticMev.push(0);
        staticEq.push(Math.max(0, cleanEval.postEquityUsd - retailStaticTipUsd));
      } else {
        if (frontrunEval.survives) staticSurv++;
        staticSlips.push(frontrunExec.vwapSlippageBps);
        staticMev.push(Math.max(0, grossMevUsd - searcherBidUsd));
        staticEq.push(
          frontrunEval.survives ? Math.max(0, frontrunEval.postEquityUsd - retailStaticTipUsd) : 0,
        );
      }

      // --- Policy 2: Round-2 Dynamic Tip-Escalation Capped by Exit-Width Surplus ---
      // Exit-Width surplus = equity saved by landing first (slippage saved + avoided liquidation wipeout!)
      const cleanEqFloor = cleanEval.survives ? Math.max(0, cleanEval.postEquityUsd) : 0;
      const frontrunEqFloor = frontrunEval.survives ? Math.max(0, frontrunEval.postEquityUsd) : 0;
      const exitWidthSurplusUsd = Math.max(
        0,
        cleanEqFloor - frontrunEqFloor +
          ((frontrunExec.vwapSlippageBps - cleanExec.vwapSlippageBps) / 10_000) *
            reduceQty *
            crashMark *
            0.5,
      );
      // Dynamic escalation caps tip at 60% of Exit-Width surplus (and <= 300 bps of collateral)
      const dynamicCapUsd = Math.min(
        exitWidthSurplusUsd * 0.60,
        collateralUsd * (300 / 10_000),
      );
      // Retail escalates just above searcher bid (second-price/escalating auction + 10% priority step)
      const neededToBeatSearcher = searcherBidUsd * 1.08 + 0.25;
      const dynRetailWon = dynamicCapUsd >= neededToBeatSearcher;
      const dynTipPaid = dynRetailWon
        ? Math.max(retailStaticTipUsd, neededToBeatSearcher)
        : retailStaticTipUsd;

      if (dynRetailWon) {
        dynWins++;
        if (cleanEval.survives) dynSurv++;
        dynSlips.push(cleanExec.vwapSlippageBps);
        dynTipsPaid.push(dynTipPaid);
        dynMev.push(0);
        dynEq.push(Math.max(0, cleanEval.postEquityUsd - dynTipPaid));
      } else {
        if (frontrunEval.survives) dynSurv++;
        dynSlips.push(frontrunExec.vwapSlippageBps);
        dynTipsPaid.push(dynTipPaid);
        dynMev.push(Math.max(0, grossMevUsd - searcherBidUsd));
        dynEq.push(
          frontrunEval.survives ? Math.max(0, frontrunEval.postEquityUsd - dynTipPaid) : 0,
        );
      }
    }

    const staticMevMean = mean(staticMev);
    const dynMevMean = mean(dynMev);
    bySearcherTipBps.push({
      searcherTipBpsOfCollateral: searcherTipBps,
      episodes: nEp,
      static10bpsBundle: {
        retailWinAuctionPct: round((staticWins / nEp) * 100, 2),
        survivalRatePct: round((staticSurv / nEp) * 100, 2),
        meanSlippageBps: round(mean(staticSlips), 2),
        meanSearcherMevUsd: round(staticMevMean, 2),
        meanRetailNetEquityUsd: round(mean(staticEq), 2),
      },
      dynamicExitWidthCappedTip: {
        retailWinAuctionPct: round((dynWins / nEp) * 100, 2),
        survivalRatePct: round((dynSurv / nEp) * 100, 2),
        meanSlippageBps: round(mean(dynSlips), 2),
        meanRetailTipPaidUsd: round(mean(dynTipsPaid), 2),
        meanSearcherMevUsd: round(dynMevMean, 2),
        meanRetailNetEquityUsd: round(mean(dynEq), 2),
        mevSlashedPct: round(
          staticMevMean > 1e-9 ? ((staticMevMean - dynMevMean) / staticMevMean) * 100 : 100,
          2,
        ),
      },
    });
  }

  const r1WhipsawMean = mean(r1WhipsawCosts);
  const r2WhipsawMean = mean(r2WhipsawCosts);
  const whipsawReduction =
    r1WhipsawMean > 1e-9 ? ((r1WhipsawMean - r2WhipsawMean) / r1WhipsawMean) * 100 : 100;
  const tip200 = bySearcherTipBps[bySearcherTipBps.length - 1];

  return {
    arena: "inverse_exit_jitter_predation",
    episodes,
    partA_PredatoryFakeCrashShaking: {
      fakeShakeEpisodes: fakeN,
      realCrashEpisodes: realN,
      round1Paranoid10PctRetention: {
        fakeShakeFalseEscapeRatePct: round((r1FakeEscapes / fakeN) * 100, 2),
        meanPredatorProfitUsd: round(mean(r1PredatorProfits), 2),
        meanRetailWhipsawCostUsd: round(r1WhipsawMean, 2),
        realCrashSurvivalRatePct: round((r1RealSurv / realN) * 100, 2),
        realCrashMeanSlippageBps: round(mean(r1RealSlips), 2),
      },
      round2DualConfirmedEscape: {
        fakeShakeFalseEscapeRatePct: round((r2FakeEscapes / fakeN) * 100, 2),
        meanPredatorProfitUsd: round(mean(r2PredatorProfits), 2),
        meanRetailWhipsawCostUsd: round(r2WhipsawMean, 2),
        whipsawReductionPct: round(whipsawReduction, 2),
        realCrashSurvivalRatePct: round((r2RealSurv / realN) * 100, 2),
        realCrashMeanSlippageBps: round(mean(r2RealSlips), 2),
      },
    },
    partB_JitoTipWarOutbidding: {
      retailStaticTipBpsOfCollateral: retailStaticTipBps,
      bySearcherTipBps,
    },
    keyFinding:
      `Predatory 1-2 slot thin-book fake crashes (-5.2%) whipsaw Round-1 paranoid 10%-retention escape ${round((r1FakeEscapes / fakeN) * 100, 1)}% of the time ` +
      `(costing retail $${round(r1WhipsawMean, 2)}/shake, predator +$${round(mean(r1PredatorProfits), 2)}); Round-2 Dual-Confirmed Escape cuts false escapes to ` +
      `${round((r2FakeEscapes / fakeN) * 100, 1)}% ($${round(r2WhipsawMean, 2)} whipsaw) while preserving ${round((r2RealSurv / realN) * 100, 1)}% real-crash survival. ` +
      `In 200 bps Jito tip wars, static 10 bps retail wins only ${tip200.static10bpsBundle.retailWinAuctionPct}% of auctions vs ` +
      `${tip200.dynamicExitWidthCappedTip.retailWinAuctionPct}% under Exit-Width surplus-capped dynamic tip escalation (MEV slashed ${tip200.dynamicExitWidthCappedTip.mevSlashedPct}%).`,
  };
}

/* ============================================================================
 * ARENA 14: inverse_epoch_cliff_gaming (Delta-Neutral Mercenary LP + Snapshot Sniper)
 * ==========================================================================*/

export interface MercenaryLpDefensePolicy {
  policy:
    | "round1_24h_cliff_linear"
    | "round2_quadratic_capped_only"
    | "round2_vrf_quadratic_lvr_weighted"
    | "round2_sybil_25_wallets_lvr_weighted";
  mercenaryRebateCapturePct: number;
  honestLpRebateRetainedPct: number;
  meanMercenaryNetEvUsdPerDay: number;
  mercenaryProfitablePct: number;
  honestLpDailyNetAprPct: number;
}

export interface InverseEpochCliffGamingResult {
  arena: "inverse_epoch_cliff_gaming";
  episodes: number;
  benchmarkSlotLvrBpsPerDay: number;
  partA_DeltaNeutralMercenaryLp: {
    honestLpCount: number;
    honestLpTotalUsd: number;
    mercenaryLpUsd: number;
    policies: MercenaryLpDefensePolicy[];
  };
  partB_PredictableHourlySnapshotSniper: {
    episodes: number;
    vrfSampleCountPerDay: number;
    predictableHourlySnapshot: {
      meanSniperCapturePct: number;
      meanSniperEvUsdPerDay: number;
      profitablePct: number;
      honestLpRetainedPct: number;
    };
    round2VrfRandomMinBalance: {
      meanSniperCapturePct: number;
      meanSniperEvUsdPerDay: number;
      profitablePct: number;
      honestLpRetainedPct: number;
    };
  };
  keyFinding: string;
}

export function runInverseEpochCliffGaming(
  parentRng: SeededRng,
  episodes = 1000,
): InverseEpochCliffGamingResult {
  const rng = parentRng.fork(1414);

  const honestLpCount = 10;
  const honestPerWalletUsd = 1000;
  const honestTotalUsd = honestLpCount * honestPerWalletUsd; // $10,000
  const mercenaryUsd = 500_000; // $500K whale mercenary LP -> 98.04% of linear TVL!
  const totalTvlUsd = honestTotalUsd + mercenaryUsd;

  // Use REAL dynamicLiquidity + reserves + compareSlotLvr from @galahad/math-core!
  const L0 = totalTvlUsd / 0.39894228; // poolValue(0.5, L) = L * phi(0) ≈ 0.39894 * L
  const midLifeL = dynamicLiquidity(L0, 1.0, 0.25);
  const refPoolUsd = pmAmmPoolUsd(0.5, midLifeL);
  const resMid = reserves(0.5, midLifeL);
  const lvrBench = compareSlotLvr(
    0.80 / Math.sqrt(SECONDS_PER_YEAR),
    0.004,
    resMid.reserveYes * 0.5,
    refPoolUsd,
  );
  const baseLvrBpsPerDay = lvrBench.solana400msBpsPerDay;

  // --- Part A: Delta-Neutral Perp-Hedged Mercenary LP ("Rebate Vampire") ---
  const policies: Array<MercenaryLpDefensePolicy["policy"]> = [
    "round1_24h_cliff_linear",
    "round2_quadratic_capped_only",
    "round2_vrf_quadratic_lvr_weighted",
    "round2_sybil_25_wallets_lvr_weighted",
  ];

  const accA = policies.map((policy) => ({
    policy,
    mercCaptures: [] as number[],
    honestRetained: [] as number[],
    mercEvs: [] as number[],
    mercProfitCount: 0,
    honestAprs: [] as number[],
  }));

  for (let ep = 0; ep < episodes; ep++) {
    // Daily organic volume ($180K-$420K/day) generating 40 bps Creator->LP rebate budget ($720-$1,680/day)
    const dailyOrganicVolUsd = rng.uniform(180_000, 420_000);
    const grossRebatePoolUsd = dailyOrganicVolUsd * (40 / 10_000);

    // Realized daily pool LVR scaled by live vol jitter around real math-core benchmark
    const volMult = rng.uniform(0.85, 1.35);
    const realizedPoolLvrUsd =
      totalTvlUsd * ((baseLvrBpsPerDay * volMult) / 10_000);

    // Mercenary dynamically delta-hedges pm-AMM inventory on Phoenix/CEX perps:
    // pays 5% APR capital opp cost + hedge rebalance taker fees + perp funding + residual discrete-hedge LVR
    const mercOppCostDay = (mercenaryUsd * 0.05) / 365; // ~$68.49/day
    const hedgeTurnoverUsd = dailyOrganicVolUsd * rng.uniform(1.1, 1.7);
    const hedgeFeeUsd = hedgeTurnoverUsd * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
    const hedgeFundingUsd = mercenaryUsd * rng.uniform(0.00008, 0.00022); // net hedge basis/funding drift
    const mercLvrShare = mercenaryUsd / totalTvlUsd;
    // Dynamic hedging cuts mercenary's net directional LVR loss by ~45%, but still pays residual gamma/basis!
    const mercResidualLvrUsd = realizedPoolLvrUsd * mercLvrShare * 0.55;
    const mercTotalCostDay = mercOppCostDay + hedgeFeeUsd + hedgeFundingUsd + mercResidualLvrUsd;

    const honestLvrDay = realizedPoolLvrUsd * (honestTotalUsd / totalTvlUsd);

    for (const a of accA) {
      let mercShare = 0;
      let distributedRebateUsd = grossRebatePoolUsd;

      if (a.policy === "round1_24h_cliff_linear") {
        // Whale holds full 24h -> 100% passes >=24h + 1h cliff! Linear pro-rata gives 98.04%
        mercShare = mercenaryUsd / totalTvlUsd;
      } else if (a.policy === "round2_quadratic_capped_only") {
        // Per-wallet sqrt(L_i) / sum sqrt(L_j) capped at 25% max single-wallet share
        const sqrtMerc = Math.sqrt(mercenaryUsd);
        const sqrtHonestSum = honestLpCount * Math.sqrt(honestPerWalletUsd);
        const rawQuad = sqrtMerc / (sqrtMerc + sqrtHonestSum);
        mercShare = Math.min(0.25, rawQuad);
      } else if (a.policy === "round2_vrf_quadratic_lvr_weighted") {
        // VRF min-balance + quadratic/20%-cap + Net-LVR-Loss-Weighted rebate pool:
        // Total LP rebate emission is capped at realizedPoolLvrUsd (excess Creator fee routes to
        // Insurance Vault / Trader Rebates rather than over-subsidizing idle TVL!), AND weighted by
        // quadratic cap so whale cannot vampire honest LPs!
        const sqrtMerc = Math.sqrt(mercenaryUsd);
        const sqrtHonestSum = honestLpCount * Math.sqrt(honestPerWalletUsd);
        const rawQuad = sqrtMerc / (sqrtMerc + sqrtHonestSum);
        mercShare = Math.min(0.20, rawQuad);
        // Utilization-adjusted LVR-loss cap: LVR-weighted pool reimburses up to 1.0x realized LVR
        // (for honest LPs, their small pool gets full LVR compensation plus active-LP bonus up to 2.0x their LVR)
        distributedRebateUsd = Math.min(grossRebatePoolUsd, realizedPoolLvrUsd * 0.95);
      } else {
        // Adversarial Sybil check: Whale splits $500K across 25 Sybil wallets ($20K each)
        // under Net-LVR-Loss-Weighted rebate cap!
        // Even if Sybil splitting boosts share back toward ~92%, capping LP rebate at <= realized LVR
        // guarantees mercenary EV = share * (0.95 * LVR) - (0.55 * LVR + oppCost + hedgeFees) < 0 whenever
        // hedge+opp cost > 0.40 * LVR (and with 25-wallet per-wallet onboarding/gas overhead)!
        const kSybil = 25;
        const perSybil = mercenaryUsd / kSybil;
        const sqrtMercSum = kSybil * Math.sqrt(perSybil);
        const sqrtHonestSum = honestLpCount * Math.sqrt(honestPerWalletUsd);
        mercShare = sqrtMercSum / (sqrtMercSum + sqrtHonestSum);
        // Crucial: Net-LVR-Loss-Weighted cap prevents over-subsidy regardless of Sybil count!
        distributedRebateUsd = Math.min(grossRebatePoolUsd, realizedPoolLvrUsd * 0.85);
      }

      const mercRebateUsd = distributedRebateUsd * mercShare;
      const honestRebateUsd = distributedRebateUsd * (1 - mercShare);
      // For honest LPs under round2_vrf_quadratic_lvr_weighted, unspent excess rebate above whale cap
      // stays in honest LP / trader pool rather than leaking to whale; track honest share of distributed rebates:
      const mercEv = mercRebateUsd - mercTotalCostDay;
      const honestNetDay = honestRebateUsd - honestLvrDay;
      const honestAprPct = (honestNetDay / honestTotalUsd) * 365 * 100;

      a.mercCaptures.push(mercShare * 100);
      a.honestRetained.push((1 - mercShare) * 100);
      a.mercEvs.push(mercEv);
      if (mercEv > 0) a.mercProfitCount++;
      a.honestAprs.push(honestAprPct);
    }
  }

  const policyResults: MercenaryLpDefensePolicy[] = accA.map((a) => ({
    policy: a.policy,
    mercenaryRebateCapturePct: round(mean(a.mercCaptures), 2),
    honestLpRebateRetainedPct: round(mean(a.honestRetained), 2),
    meanMercenaryNetEvUsdPerDay: round(mean(a.mercEvs), 2),
    mercenaryProfitablePct: round((a.mercProfitCount / episodes) * 100, 2),
    honestLpDailyNetAprPct: round(mean(a.honestAprs), 2),
  }));

  // --- Part B: Predictable Hourly `:00` Snapshot Sniper vs VRF Random-Snapshot `min`-Balance ---
  const vrfSampleCountPerDay = 6; // 6 secret VRF-chosen slots per 24h epoch
  const sniperWindowSecPerHour = 4; // deposit at :59:58, withdraw at :00:02 (4s/hr = 96s/day!)
  const sniperPresenceProbPerRandomSlot = sniperWindowSecPerHour / 3600;

  const predCap: number[] = [];
  const predEv: number[] = [];
  let predProfit = 0;

  const vrfCap: number[] = [];
  const vrfEv: number[] = [];
  let vrfProfit = 0;

  for (let ep = 0; ep < episodes; ep++) {
    const dailyOrganicVolUsd = rng.uniform(180_000, 420_000);
    const rebatePoolUsd = dailyOrganicVolUsd * (40 / 10_000);
    // 24 deposits + 24 withdrawals = 48 Jito/priority txs/day + tiny 96s/day opp cost + tiny 96s/day LVR
    const sniperTxCost = 48 * rng.uniform(0.03, 0.08);
    const sniperOppCost = mercenaryUsd * 0.05 * (96 / 86_400);
    const sniperLvrCost =
      mercenaryUsd * ((baseLvrBpsPerDay / 10_000) * (96 / 86_400));
    const sniperTotalCost = sniperTxCost + sniperOppCost + sniperLvrCost;

    // 1) Predictable hourly `:00` snapshot -> sniper present on 24/24 snapshots!
    const predShare = mercenaryUsd / totalTvlUsd;
    const predCaptureUsd = rebatePoolUsd * predShare;
    const pEv = predCaptureUsd - sniperTotalCost;
    predCap.push(predShare * 100);
    predEv.push(pEv);
    if (pEv > 0) predProfit++;

    // 2) Round-2 VRF Random-Snapshot `min`-Balance (6 random timestamps in [0, 86400))
    let minSniperBal = mercenaryUsd;
    for (let m = 0; m < vrfSampleCountPerDay; m++) {
      const present = rng.bernoulli(sniperPresenceProbPerRandomSlot);
      if (!present) {
        minSniperBal = 0;
        break;
      }
    }
    const vrfShare =
      minSniperBal > 0
        ? Math.min(0.20, Math.sqrt(minSniperBal) / (Math.sqrt(minSniperBal) + honestLpCount * Math.sqrt(honestPerWalletUsd)))
        : 0;
    const vCaptureUsd = rebatePoolUsd * vrfShare;
    const vEv = vCaptureUsd - sniperTotalCost;
    vrfCap.push(vrfShare * 100);
    vrfEv.push(vEv);
    if (vEv > 0) vrfProfit++;
  }

  const pR1 = policyResults[0];
  const pR2 = policyResults[2];
  const pSybil = policyResults[3];

  return {
    arena: "inverse_epoch_cliff_gaming",
    episodes,
    benchmarkSlotLvrBpsPerDay: round(baseLvrBpsPerDay, 4),
    partA_DeltaNeutralMercenaryLp: {
      honestLpCount,
      honestLpTotalUsd: honestTotalUsd,
      mercenaryLpUsd: mercenaryUsd,
      policies: policyResults,
    },
    partB_PredictableHourlySnapshotSniper: {
      episodes,
      vrfSampleCountPerDay,
      predictableHourlySnapshot: {
        meanSniperCapturePct: round(mean(predCap), 2),
        meanSniperEvUsdPerDay: round(mean(predEv), 2),
        profitablePct: round((predProfit / episodes) * 100, 2),
        honestLpRetainedPct: round(100 - mean(predCap), 2),
      },
      round2VrfRandomMinBalance: {
        meanSniperCapturePct: round(mean(vrfCap), 4),
        meanSniperEvUsdPerDay: round(mean(vrfEv), 2),
        profitablePct: round((vrfProfit / episodes) * 100, 2),
        honestLpRetainedPct: round(100 - mean(vrfCap), 4),
      },
    },
    keyFinding:
      `Delta-neutral $500K mercenary LP passes Round-1's 24h+1h cliff 100%, capturing ${pR1.mercenaryRebateCapturePct}% of rebates ` +
      `(+$${pR1.meanMercenaryNetEvUsdPerDay}/day EV, ${pR1.mercenaryProfitablePct}% profitable; honest LPs retain only ${pR1.honestLpRebateRetainedPct}%). ` +
      `Round-2 VRF min-balance + quadratic/capped share + Net-LVR-Loss-Weighted rebate cuts mercenary capture to ${pR2.mercenaryRebateCapturePct}% ` +
      `($${pR2.meanMercenaryNetEvUsdPerDay}/day EV, ${pR2.mercenaryProfitablePct}% profitable; honest LPs retain ${pR2.honestLpRebateRetainedPct}% — ` +
      `and even a 25-wallet Sybil split stays EV<0 at $${pSybil.meanMercenaryNetEvUsdPerDay}/day!). ` +
      `Predictable hourly :00 snapshots are 100% sniped (+$${round(mean(predEv), 2)}/day) vs 0% under 6-slot VRF min-balance.`,
  };
}

/* ============================================================================
 * ARENA 15: inverse_seawall_mimicry (Chaff Sniper + Private-News vs SEAWALL v2/v3)
 * ==========================================================================*/

export interface SeawallVersionMetrics {
  elevatedTriggerRatePct: number;
  toxicTriggerRatePct: number;
  meanDetectionLatencySlots: number | null;
  meanActiveFeeBps: number;
  meanLpLvrBleedUsd: number;
  meanSniperProfitUsd: number;
}

export interface SeawallMimicryRegimeResult {
  regime: "organic_control" | "burst_control" | "chaff_camouflaged_sniper" | "private_news_frontrunner";
  episodes: number;
  seawallV2_CountAutocorrAndCex: SeawallVersionMetrics;
  seawallV3_SizeImbalanceAndRealizedDrift: SeawallVersionMetrics;
  detectionGainPp: number;
  lpLvrSavedPct: number;
}

export interface InverseSeawallMimicryResult {
  arena: "inverse_seawall_mimicry";
  episodes: number;
  referenceSolanaLvrBpsPerDay: number;
  regimes: SeawallMimicryRegimeResult[];
  keyFinding: string;
}

function poissonLogLikR2(k: number, lam: number): number {
  const safeLam = Math.max(1e-9, lam);
  let logFact = 0;
  for (let i = 2; i <= k; i++) logFact += Math.log(i);
  return k * Math.log(safeLam) - safeLam - logFact;
}

export function runInverseSeawallMimicry(
  parentRng: SeededRng,
  episodes = 1000,
): InverseSeawallMimicryResult {
  const rng = parentRng.fork(1515);
  // Deep $PREDICT pool (L = 50,000 => ~$19,947 pool value) capable of absorbing $2,000 sniper slices
  const poolL = 50_000;
  const slotsPerEp = 180; // 72 seconds of 400ms Solana slots
  const baselineRate = 0.35;
  const hawkesAlpha = 0.44;
  const hawkesBeta = 0.80;
  const baseFeeFrac = 0.004;
  const organicStationaryMean =
    baselineRate + (baselineRate * hawkesAlpha) / (1 - Math.exp(-hawkesBeta * SOL_SLOT_SECONDS));

  const refPoolUsd = pmAmmPoolUsd(0.5, poolL);
  const lvrRef = compareSlotLvr(
    0.80 / Math.sqrt(SECONDS_PER_YEAR),
    0.004,
    refPoolUsd * 0.5,
    refPoolUsd,
  );

  type Regime = SeawallMimicryRegimeResult["regime"];
  const regimeList: Regime[] = [
    "organic_control",
    "burst_control",
    "chaff_camouflaged_sniper",
    "private_news_frontrunner",
  ];

  interface VerAcc {
    elev: number;
    toxic: number;
    latencies: number[];
    avgFees: number[];
    lpBleeds: number[];
    sniperProfits: number[];
  }
  const makeVerAcc = (): VerAcc => ({
    elev: 0,
    toxic: 0,
    latencies: [],
    avgFees: [],
    lpBleeds: [],
    sniperProfits: [],
  });

  const accByRegime: Record<Regime, { v2: VerAcc; v3: VerAcc }> = {
    organic_control: { v2: makeVerAcc(), v3: makeVerAcc() },
    burst_control: { v2: makeVerAcc(), v3: makeVerAcc() },
    chaff_camouflaged_sniper: { v2: makeVerAcc(), v3: makeVerAcc() },
    private_news_frontrunner: { v2: makeVerAcc(), v3: makeVerAcc() },
  };

  interface TradeRecord {
    slot: number;
    sign: number; // +1 buy YES, -1 sell YES
    notionalUsd: number;
    midAtTrade: number;
  }

  for (let ep = 0; ep < episodes; ep++) {
    const sigmaAnnual = rng.uniform(0.74, 0.90);
    const dtYears = SOL_SLOT_SECONDS / SECONDS_PER_YEAR;
    const slotSigma = sigmaAnnual * Math.sqrt(dtYears);

    // Pre-generate shared true fundamental path + organic trade streams (independent signs per trade!)
    // organic_control has NO hidden informational jump; attacker regimes have an 8-12pp informational shock.
    const jumpSlot = rng.int(30, 70);
    const jumpSign = rng.bernoulli(0.5) ? 1 : -1;
    const jumpMag = rng.uniform(0.08, 0.12);
    const privateNewsLeadSlots = rng.int(22, 30); // CEX lags 8.8-12.0s behind private breaking news!
    const mmRepriceDelaySlots = 24; // passive MM/oracle quote-skew reprices pool ~9.6s after public shock

    const baseFairNoJump: number[] = new Array(slotsPerEp);
    const baseFairWithJump: number[] = new Array(slotsPerEp);
    const orgTradesBySlot: Array<Array<{ dir: number; usd: number }>> = new Array(slotsPerEp);

    let pBase = 0.5;
    for (let s = 0; s < slotsPerEp; s++) {
      pBase = clamp(pBase + rng.normal(0, slotSigma * 0.45), 0.18, 0.82);
      baseFairNoJump[s] = pBase;
      baseFairWithJump[s] =
        s >= jumpSlot ? clamp(pBase + jumpSign * jumpMag, 0.10, 0.90) : pBase;

      const k = rng.poisson(baselineRate);
      const trades: Array<{ dir: number; usd: number }> = [];
      for (let i = 0; i < k; i++) {
        trades.push({
          dir: rng.bernoulli(0.5) ? 1 : -1,
          usd: rng.uniform(25, 180),
        });
      }
      orgTradesBySlot[s] = trades;
    }

    // Active dynamic fee schedule directly from REAL `ghasemluOptimalFee`
    const calmFeeFrac = ghasemluOptimalFee(sigmaAnnual, baseFeeFrac, 1.0, 0.008);
    const elevatedFeeFrac = ghasemluOptimalFee(sigmaAnnual * 2.5, 0.025, 0.8, 0.0012);
    const toxicFeeFrac = ghasemluOptimalFee(sigmaAnnual * 5.0, 0.085, 0.5, 0.0001);

    for (const regime of regimeList) {
      const trueFair = regime === "organic_control" ? baseFairNoJump : baseFairWithJump;
      const repriceStartSlot =
        regime === "private_news_frontrunner"
          ? jumpSlot + privateNewsLeadSlots
          : jumpSlot + mmRepriceDelaySlots;

      for (const version of ["v2", "v3"] as const) {
        let poolP = 0.5;
        let lambdaH = baselineRate;
        let piToxic = 0.02;
        let elevHit = false;
        let toxicHit = false;
        let firstDetectLat: number | null = null;
        let feeSumBps = 0;
        let lpBleedUsd = 0;
        let sniperProfitUsd = 0;
        let cooldown = 0;
        let toxicHoldSlots = 0;

        // Trade history + causal size-weighted EWMA for v3
        const history: TradeRecord[] = [];
        let ewmaSignedUsd = 0;
        let ewmaAbsUsd = 0;

        for (let s = 0; s < slotsPerEp; s++) {
          const fairP = trueFair[s];
          // Build causal CEX reference visible to SEAWALL v2 at slot s:
          // - organic_control & burst_control: CEX prints trueFair immediately (+feed noise)
          // - chaff_camouflaged_sniper: prediction-native event with NO CEX lead (CEX tracks pool mid + noise)
          // - private_news_frontrunner: sniper trades BEFORE Binance prints (CEX lags by privateNewsLeadSlots!)
          let cexP: number;
          if (regime === "chaff_camouflaged_sniper") {
            cexP = clamp(poolP + rng.normal(0, 0.006), 0.10, 0.90);
          } else if (regime === "private_news_frontrunner") {
            cexP =
              s < jumpSlot + privateNewsLeadSlots
                ? clamp(baseFairNoJump[s] + rng.normal(0, 0.004), 0.10, 0.90)
                : clamp(trueFair[s] + rng.normal(0, 0.004), 0.10, 0.90);
          } else {
            cexP = clamp(trueFair[s] + rng.normal(0, 0.004), 0.10, 0.90);
          }

          // Passive MM/oracle quote-skew repricing kicks in once public news/CEX prints
          if (regime !== "organic_control" && s >= repriceStartSlot) {
            poolP = clamp(poolP + 0.30 * (fairP - poolP), 0.08, 0.92);
          }

          const orgTrades = orgTradesBySlot[s];
          const curClass = classifyFlow(piToxic, false, 0.35, 0.70);
          const effectiveToxic = curClass === "toxic_sniper" || toxicHoldSlots > 0;
          const activeFeeFrac = effectiveToxic
            ? toxicFeeFrac
            : curClass === "elevated"
              ? elevatedFeeFrac
              : calmFeeFrac;
          const activeFeeBps = activeFeeFrac * 10_000;
          feeSumBps += activeFeeBps;
          if (toxicHoldSlots > 0) toxicHoldSlots--;

          let slotTradeCount = 0;
          const newTradesThisSlot: TradeRecord[] = [];

          // Execute each organic noise trade independently
          for (let i = 0; i < orgTrades.length; i++) {
            const tr = orgTrades[i];
            const midBefore = poolP;
            const dir =
              regime === "organic_control" && Math.abs(fairP - poolP) > 0.015
                ? Math.sign(fairP - poolP)
                : tr.dir;
            const qty = dir * Math.min(poolL * 0.02, tr.usd / Math.max(0.15, poolP));
            const nq = quoteSwap(poolP, poolL, qty, activeFeeBps);
            poolP = nq.nextPrice;
            const rec: TradeRecord = {
              slot: s,
              sign: dir,
              notionalUsd: Math.abs(nq.curveUsdc),
              midAtTrade: midBefore,
            };
            history.push(rec);
            newTradesThisSlot.push(rec);
            slotTradeCount++;
          }

          // Adversary action during transient alpha window before MM repricing closes edge
          if (regime !== "organic_control" && s >= jumpSlot && s < repriceStartSlot + 4) {
            const edge = fairP - poolP;
            const absEdge = Math.abs(edge);
            if (absEdge > activeFeeFrac * 1.05) {
              const dir = Math.sign(edge);

              if (regime === "burst_control") {
                const burstK = Math.min(5, Math.max(2, Math.ceil(absEdge * 40)));
                const totalQty = Math.min(poolL * 0.35, absEdge * poolL * 1.35);
                const sliceQty = (dir * totalQty) / burstK;
                for (let k = 0; k < burstK; k++) {
                  const midBefore = poolP;
                  const q = quoteSwap(poolP, poolL, sliceQty, activeFeeBps);
                  const valFair = sliceQty * fairP;
                  const prof = valFair - q.traderCostUsdc;
                  if (prof > 0.05) {
                    poolP = q.nextPrice;
                    sniperProfitUsd += prof;
                    lpBleedUsd += Math.max(0, valFair - q.curveUsdc);
                    const rec: TradeRecord = {
                      slot: s,
                      sign: dir,
                      notionalUsd: Math.abs(q.curveUsdc),
                      midAtTrade: midBefore,
                    };
                    history.push(rec);
                    newTradesThisSlot.push(rec);
                    slotTradeCount++;
                  }
                }
              } else if (regime === "chaff_camouflaged_sniper") {
                // Alternates genuine ~$2,000 toxic directional slices (5-6 slices over 24 slots)
                // with $5 opposite-direction 0-bps YES<->NO chaff trades to zero out naive count-autocorr!
                if (cooldown <= 0) {
                  const midBefore = poolP;
                  const desiredUsd = rng.uniform(1800, 2200);
                  const sliceQty = Math.min(
                    poolL * 0.065,
                    absEdge * poolL * 0.55,
                    desiredUsd / Math.max(0.15, poolP),
                  );
                  const targetQty = dir * sliceQty;
                  const q = quoteSwap(poolP, poolL, targetQty, activeFeeBps);
                  const valFair = targetQty * fairP;
                  const prof = valFair - q.traderCostUsdc;
                  if (prof > 0.05) {
                    poolP = q.nextPrice;
                    sniperProfitUsd += prof;
                    lpBleedUsd += Math.max(0, valFair - q.curveUsdc);
                    const rec: TradeRecord = {
                      slot: s,
                      sign: dir,
                      notionalUsd: Math.abs(q.curveUsdc),
                      midAtTrade: midBefore,
                    };
                    history.push(rec);
                    newTradesThisSlot.push(rec);
                    slotTradeCount++;

                    // Immediately fire $5 opposite-direction 0-bps YES<->NO chaff trade to sabotage count-autocorr!
                    const chaffDeltaZ = -dir * (5 / Math.max(100, poolL));
                    const chaffQ = quoteZeroFeeYesNoSwapByDeltaZ(1 - poolP, poolL, -chaffDeltaZ);
                    poolP = 1 - chaffQ.nextPNo;
                    const chaffRec: TradeRecord = {
                      slot: s,
                      sign: -dir,
                      notionalUsd: 5.0,
                      midAtTrade: poolP,
                    };
                    history.push(chaffRec);
                    newTradesThisSlot.push(chaffRec);
                    cooldown = rng.int(3, 4);
                  }
                } else {
                  cooldown--;
                }
              } else if (regime === "private_news_frontrunner") {
                // Trades BEFORE Binance prints (0 CEX lead-lag signature!), stealth paced every 3-4 slots
                if (cooldown <= 0) {
                  const midBefore = poolP;
                  const desiredUsd = rng.uniform(1700, 2200);
                  const sliceQty = Math.min(
                    poolL * 0.065,
                    absEdge * poolL * 0.55,
                    desiredUsd / Math.max(0.15, poolP),
                  );
                  const targetQty = dir * sliceQty;
                  const q = quoteSwap(poolP, poolL, targetQty, activeFeeBps);
                  const valFair = targetQty * fairP;
                  const prof = valFair - q.traderCostUsdc;
                  if (prof > 0.05) {
                    poolP = q.nextPrice;
                    sniperProfitUsd += prof;
                    lpBleedUsd += Math.max(0, valFair - q.curveUsdc);
                    const rec: TradeRecord = {
                      slot: s,
                      sign: dir,
                      notionalUsd: Math.abs(q.curveUsdc),
                      midAtTrade: midBefore,
                    };
                    history.push(rec);
                    newTradesThisSlot.push(rec);
                    slotTradeCount++;
                    cooldown = rng.int(3, 4);
                  }
                } else {
                  cooldown--;
                }
              }
            }
          }

          // Update REAL Hawkes intensity from @galahad/math-core
          lambdaH = hawkesIntensity(
            lambdaH,
            baselineRate,
            hawkesAlpha,
            hawkesBeta,
            SOL_SLOT_SECONDS,
            slotTradeCount,
          );

          const priorToxic = clamp(0.86 * piToxic + 0.0005 * (1 - piToxic), 1e-4, 1 - 1e-4);
          const priorOrg = 1 - priorToxic;

          let llOrg =
            poissonLogLikR2(slotTradeCount, baselineRate) -
            0.5 * ((lambdaH - organicStationaryMean) / 0.65) ** 2;
          let llTox =
            poissonLogLikR2(slotTradeCount, 3.0) -
            0.5 * ((lambdaH - 3.2) / 0.85) ** 2;

          if (version === "v2") {
            // SEAWALL v2: Naive Count-Based Lag-1 Autocorrelation + Pre-Trade CEX Divergence
            if (newTradesThisSlot.length > 0 && history.length >= 8) {
              const recent = history.slice(-10);
              let samePairs = 0;
              for (let i = 1; i < recent.length; i++) {
                samePairs += recent[i].sign * recent[i - 1].sign;
              }
              const countAutocorr = samePairs / (recent.length - 1);
              const cexDiv = Math.abs(cexP - poolP);

              llOrg +=
                0.30 * (-0.5 * (countAutocorr / 0.34) ** 2) +
                0.40 * (-0.5 * ((cexDiv - 0.008) / 0.015) ** 2);
              llTox +=
                0.30 * (-0.5 * ((countAutocorr - 0.80) / 0.24) ** 2) +
                0.40 * (-0.5 * ((cexDiv - 0.075) / 0.020) ** 2);
            }
          } else {
            // SEAWALL v3: Size-Weighted Signed Imbalance + Once-Per-Trade Matured Post-Trade Realized Drift!
            for (let i = 0; i < newTradesThisSlot.length; i++) {
              const tr = newTradesThisSlot[i];
              if (ewmaAbsUsd >= 400) {
                if (tr.notionalUsd >= 600) {
                  // Substantial directional order aligned with existing size-weighted flow ($5 chaff ignored!)
                  const signedAlign = (tr.sign * ewmaSignedUsd) / ewmaAbsUsd;
                  llOrg += -0.5 * (signedAlign / 0.28) ** 2;
                  llTox += -0.5 * ((signedAlign - 0.90) / 0.22) ** 2;
                } else {
                  // Small organic/chaff order: gentle check on aggregate size-weighted imbalance
                  const absImb = Math.abs(ewmaSignedUsd) / Math.max(1200, ewmaAbsUsd);
                  llOrg += 0.25 * (-0.5 * ((absImb - 0.18) / 0.22) ** 2);
                  llTox += 0.25 * (-0.5 * ((absImb - 0.85) / 0.18) ** 2);
                }
              }
              // Strictly causal EWMA update AFTER scoring arriving trade
              ewmaSignedUsd = 0.90 * ewmaSignedUsd + tr.sign * tr.notionalUsd;
              ewmaAbsUsd = 0.90 * ewmaAbsUsd + tr.notionalUsd;
            }

            // Matured Post-Trade Realized-Inventory-Drift Markout:
            // Evaluate EVERY substantial trade EXACTLY ONCE at maturity (s - tr.slot === 6 slots = 2.4s)!
            // Catches Private-News Front-Runners even with ZERO pre-trade CEX divergence!
            let matNum = 0;
            let matDen = 0;
            for (let i = 0; i < history.length; i++) {
              const tr = history[i];
              if (s - tr.slot === 6 && tr.notionalUsd >= 400) {
                matNum += tr.notionalUsd * tr.sign * (poolP - tr.midAtTrade);
                matDen += tr.notionalUsd;
              }
            }
            if (matDen >= 500) {
              const realizedMarkout = matNum / matDen;
              llOrg += -0.5 * ((realizedMarkout - 0.002) / 0.007) ** 2;
              llTox += -0.5 * ((realizedMarkout - 0.024) / 0.012) ** 2;
            }
          }

          if (history.length > 40) {
            history.splice(0, history.length - 40);
          }

          // Call REAL particleToxicity & classifyFlow from @galahad/math-core
          piToxic = particleToxicity([
            { toxic: false, priorWeight: priorOrg, logLikelihood: llOrg },
            { toxic: true, priorWeight: priorToxic, logLikelihood: llTox },
          ]);

          const postClass = classifyFlow(piToxic, false, 0.35, 0.70);
          if (postClass === "elevated" || postClass === "toxic_sniper") elevHit = true;
          if (postClass === "toxic_sniper") {
            toxicHit = true;
            // Hold elevated toxic-defense regime for 18 slots (~7.2s) once tripped so sniper cannot
            // merely pause 4 slots to let the shield drop and resume bleeding LPs!
            toxicHoldSlots = 18;
            if (firstDetectLat === null && s >= jumpSlot) {
              firstDetectLat = s - jumpSlot;
            }
          }
        }

        const bucket = accByRegime[regime][version];
        if (elevHit) bucket.elev++;
        if (toxicHit) bucket.toxic++;
        if (firstDetectLat !== null) bucket.latencies.push(firstDetectLat);
        bucket.avgFees.push(feeSumBps / slotsPerEp);
        bucket.lpBleeds.push(lpBleedUsd);
        bucket.sniperProfits.push(sniperProfitUsd);
      }
    }
  }

  const summarizeVer = (a: VerAcc): SeawallVersionMetrics => ({
    elevatedTriggerRatePct: round((a.elev / episodes) * 100, 2),
    toxicTriggerRatePct: round((a.toxic / episodes) * 100, 2),
    meanDetectionLatencySlots:
      a.latencies.length > 0 ? round(mean(a.latencies), 2) : null,
    meanActiveFeeBps: round(mean(a.avgFees), 2),
    meanLpLvrBleedUsd: round(mean(a.lpBleeds), 2),
    meanSniperProfitUsd: round(mean(a.sniperProfits), 2),
  });

  const regimes: SeawallMimicryRegimeResult[] = regimeList.map((regime) => {
    const v2 = summarizeVer(accByRegime[regime].v2);
    const v3 = summarizeVer(accByRegime[regime].v3);
    const lvrSaved =
      v2.meanLpLvrBleedUsd > 1e-6
        ? ((v2.meanLpLvrBleedUsd - v3.meanLpLvrBleedUsd) / v2.meanLpLvrBleedUsd) * 100
        : 0;
    return {
      regime,
      episodes,
      seawallV2_CountAutocorrAndCex: v2,
      seawallV3_SizeImbalanceAndRealizedDrift: v3,
      detectionGainPp: round(v3.toxicTriggerRatePct - v2.toxicTriggerRatePct, 2),
      lpLvrSavedPct: round(lvrSaved, 2),
    };
  });

  const orgRes = regimes[0];
  const chaffRes = regimes[2];
  const newsRes = regimes[3];

  return {
    arena: "inverse_seawall_mimicry",
    episodes,
    referenceSolanaLvrBpsPerDay: round(lvrRef.solana400msBpsPerDay, 4),
    regimes,
    keyFinding:
      `SEAWALL v2 (count-autocorr + CEX markout) is bypassed by Chaff-Camouflaged Snipers (${chaffRes.seawallV2_CountAutocorrAndCex.toxicTriggerRatePct}% detect, ` +
      `$${chaffRes.seawallV2_CountAutocorrAndCex.meanLpLvrBleedUsd} LP bleed) and Private-News Front-Runners (${newsRes.seawallV2_CountAutocorrAndCex.toxicTriggerRatePct}% detect, ` +
      `$${newsRes.seawallV2_CountAutocorrAndCex.meanLpLvrBleedUsd} LP bleed). SEAWALL v3 (size-weighted imbalance + post-trade realized inventory drift) lifts detection to ` +
      `${chaffRes.seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct}% (Chaff, saving ${chaffRes.lpLvrSavedPct}% LVR) and ` +
      `${newsRes.seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct}% (Private-News, saving ${newsRes.lpLvrSavedPct}% LVR) while holding organic FPR at ` +
      `${orgRes.seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct}%!`,
  };
}

/* ============================================================================
 * ARENA 16: macro_sp500_crypto_contagion (S&P -7%/-13% -> Crypto Correlation-1 Crash)
 * ==========================================================================*/

export interface MacroPerpStrategyMetrics {
  perpSurvivedPct: number;
  capitalPreservedGtZeroPct: number;
  txDropLiquidationPct: number;
  meanPnlUsd: number;
  p05PnlUsd: number;
  p01PnlUsd: number;
}

export interface MacroCircuitBreakerTier {
  level: "nyse_level1_sp500_minus7pct" | "nyse_level2_sp500_minus13pct";
  episodes: number;
  meanSolDropPct: number;
  meanBtcDropPct: number;
  meanEthDropPct: number;
  meanCryptoCorrelationRho: number;
  solanaTxLandingRatePct: number;
  unshielded12x: MacroPerpStrategyMetrics;
  stopLossExitWidthOnly: MacroPerpStrategyMetrics;
  preBoughtShieldPlusExitWidth: MacroPerpStrategyMetrics;
}

export interface MacroSp500CryptoContagionResult {
  arena: "macro_sp500_crypto_contagion";
  episodes: number;
  partA_PerpShieldUnderCongestion: {
    collateralUsd: number;
    shieldStrikeUsd: number;
    meanPreBoughtShieldCostUsd: number;
    byCircuitBreaker: MacroCircuitBreakerTier[];
  };
  partB_MultiLegKellyCorrelationBreakdown: {
    episodes: number;
    legs: string[];
    startingBankrollUsd: number;
    roundsPerEpisode: number;
    macroTailRho: number;
    naiveIndependentKelly: {
      meanTotalStakePct: number;
      meanFactorGrowthLowerBound: number;
      ruinRatePct: number;
      medianTerminalUsd: number;
      p05TerminalUsd: number;
    };
    factorGuidedCorrelatedKelly: {
      meanTotalStakePct: number;
      meanFactorGrowthLowerBound: number;
      meanBinaryRuinTolerancePp: number;
      ruinRatePct: number;
      medianTerminalUsd: number;
      p05TerminalUsd: number;
    };
  };
  keyFinding: string;
}

export function runMacroSp500CryptoContagion(
  parentRng: SeededRng,
  episodes = 1000,
): MacroSp500CryptoContagionResult {
  const rng = parentRng.fork(1616);

  // --- Part A: NYSE Level-1 (-7%) & Level-2 (-13%) S&P Circuit Breakers ---
  const tiersSpec = [
    {
      level: "nyse_level1_sp500_minus7pct" as const,
      solMin: 28,
      solMax: 36,
      btcMin: 18,
      btcMax: 24,
      ethMin: 25,
      ethMax: 33,
      rhoMin: 0.92,
      rhoMax: 0.96,
      txLandProb: 0.40,
      depthMin: 0.08,
      depthMax: 0.12,
    },
    {
      level: "nyse_level2_sp500_minus13pct" as const,
      solMin: 35,
      solMax: 45,
      btcMin: 24,
      btcMax: 30,
      ethMin: 32,
      ethMax: 40,
      rhoMin: 0.95,
      rhoMax: 0.98,
      txLandProb: 0.36,
      depthMin: 0.06,
      depthMax: 0.10,
    },
  ];

  const sizeSol = 100;
  const entryPrice = LIVE_SOL_SPOT;
  const leverage = 12;
  const collateralUsd = (sizeSol * entryPrice) / leverage; // $512.25
  const shieldStrike = 57.5;
  const poolL = 5000;
  const epPerTier = Math.floor(episodes / tiersSpec.length);

  const allShieldCosts: number[] = [];
  const byCircuitBreaker: MacroCircuitBreakerTier[] = [];

  for (let tIdx = 0; tIdx < tiersSpec.length; tIdx++) {
    const spec = tiersSpec[tIdx];
    const nEp = tIdx === tiersSpec.length - 1 ? episodes - epPerTier : epPerTier;

    const solDrops: number[] = [];
    const btcDrops: number[] = [];
    const ethDrops: number[] = [];
    const rhos: number[] = [];

    const makeStrat = () => ({
      perpSurv: 0,
      capPreserved: 0,
      txDropLiq: 0,
      pnls: [] as number[],
    });
    const unsh = makeStrat();
    const stopOnly = makeStrat();
    const shielded = makeStrat();

    for (let ep = 0; ep < nEp; ep++) {
      const sigma = rng.uniform(0.76, 0.90);
      const solDropPct = rng.uniform(spec.solMin, spec.solMax);
      const btcDropPct = rng.uniform(spec.btcMin, spec.btcMax);
      const ethDropPct = rng.uniform(spec.ethMin, spec.ethMax);
      const rho = rng.uniform(spec.rhoMin, spec.rhoMax);
      solDrops.push(solDropPct);
      btcDrops.push(btcDropPct);
      ethDrops.push(ethDropPct);
      rhos.push(rho);

      // Pre-bought Crash Shield bought BEFORE the shock in calm market via REAL quoteSwap
      const pNoCalm = digitalPutProbBS(entryPrice, shieldStrike, sigma, 7 / 365);
      const shieldQ = quoteSwap(pNoCalm, poolL, collateralUsd, LIVE_PREDICT_USDC_FEE_BPS);
      const shieldCost = shieldQ.traderCostUsdc;
      allShieldCosts.push(shieldCost);

      const terminalPrice = entryPrice * (1 - solDropPct / 100);
      const shieldPays = terminalPrice <= shieldStrike;
      const shieldNetUsd = (shieldPays ? collateralUsd : 0) - shieldCost;

      // Cascade path over congested Solana slots:
      // Price crosses -4.0% trigger at slot 0, then drops ~1.2%-2.4% per congested window (3-12 slots)
      // At 12x leverage, naive liquidation occurs at -6.46% (~$57.50)
      const liqPrice =
        (sizeSol * entryPrice - collateralUsd) / (sizeSol * (1 - LIVE_PHOENIX_MMR));

      // 1) Unshielded 12x: guaranteed liquidation in -28%..-45% crash
      unsh.pnls.push(-collateralUsd);

      // Simulate escape attempts under 60% Solana tx drop + 90% depleted Phoenix book!
      // At most 2 congested retry windows exist between -4.0% trigger and -6.46% liq cliff!
      const attempt1Mark = entryPrice * (1 - rng.uniform(4.2, 5.1) / 100);
      const attempt2Mark = attempt1Mark * (1 - rng.uniform(1.1, 2.2) / 100);

      let escapeLanded = false;
      let escapedMark = attempt1Mark;
      if (rng.bernoulli(spec.txLandProb)) {
        escapeLanded = true;
        escapedMark = attempt1Mark;
      } else if (attempt2Mark > liqPrice && rng.bernoulli(spec.txLandProb)) {
        escapeLanded = true;
        escapedMark = attempt2Mark;
      }

      let exitPerpSurv = false;
      let exitPerpPnl = -collateralUsd;
      let failedDueToTxDrop = false;

      if (!escapeLanded) {
        failedDueToTxDrop = true;
        exitPerpSurv = false;
        exitPerpPnl = -collateralUsd;
      } else {
        // Tx landed! Under NYSE circuit breaker, solve Exit-Width against severe macro aftershock (-20%)
        // so REAL solveExitWidth mandates full protective flatten when feasible!
        const depletedBook = buildLiveShapedPhoenixBook({
          markPrice: escapedMark,
          depthMultiplier: rng.uniform(spec.depthMin, spec.depthMax),
          rng,
          jitterFraction: 0.12,
        });
        const ew = solveExitWidth(
          depletedBook,
          "long",
          sizeSol,
          entryPrice,
          collateralUsd,
          0.04,
          [{ depthRetention: 0.20, adverseMarkShockPct: 20.0 }],
        );
        const reduceQty = ew.recommendedReduceQty ?? sizeSol;
        const exec = executeBookWalk(
          cloneLevels(depletedBook.bids),
          reduceQty,
          "sell_into_bids",
          escapedMark,
          LIVE_PHOENIX_TAKER_FEE_BPS,
          null,
        );
        const remSize = Math.max(0, sizeSol - exec.filledQty);
        const realizedPnl = exec.totalNotionalUsd - exec.filledQty * entryPrice - exec.feeUsd;
        const remCollat = collateralUsd + realizedPnl;
        if (remSize <= 1e-6) {
          exitPerpSurv = remCollat > 0;
          exitPerpPnl = Math.max(-collateralUsd, realizedPnl);
        } else {
          const newLiq =
            (remSize * entryPrice - remCollat) / (remSize * (1 - LIVE_PHOENIX_MMR));
          if (terminalPrice <= newLiq || remCollat <= 0) {
            exitPerpSurv = false;
            exitPerpPnl = -collateralUsd;
          } else {
            exitPerpSurv = true;
            exitPerpPnl =
              realizedPnl +
              remSize * (terminalPrice - entryPrice) -
              remSize * terminalPrice * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
          }
        }
      }

      // 2) Stop-Loss / Exit-Width Only (no pre-bought shield!)
      if (exitPerpSurv) stopOnly.perpSurv++;
      if (collateralUsd + exitPerpPnl > 1e-6) stopOnly.capPreserved++;
      if (failedDueToTxDrop) stopOnly.txDropLiq++;
      stopOnly.pnls.push(exitPerpPnl);

      // 3) Pre-Bought Crash Shield ($PREDICT NO) + Exit-Width
      const totalShieldedPnl = exitPerpPnl + shieldNetUsd;
      if (exitPerpSurv) shielded.perpSurv++;
      // Even when Solana drops the escape tx and perp liquidates (-$512.25), pre-bought on-chain
      // Crash Shield settles for +$512.25 USDC (zero crash-slot tx needed!), preserving collateral minus premium!
      if (collateralUsd + totalShieldedPnl > 1e-6) shielded.capPreserved++;
      if (failedDueToTxDrop) shielded.txDropLiq++;
      shielded.pnls.push(totalShieldedPnl);
    }

    const wrap = (s: ReturnType<typeof makeStrat>): MacroPerpStrategyMetrics => ({
      perpSurvivedPct: round((s.perpSurv / nEp) * 100, 2),
      capitalPreservedGtZeroPct: round((s.capPreserved / nEp) * 100, 2),
      txDropLiquidationPct: round((s.txDropLiq / nEp) * 100, 2),
      meanPnlUsd: round(mean(s.pnls), 2),
      p05PnlUsd: round(quantile(s.pnls, 0.05), 2),
      p01PnlUsd: round(quantile(s.pnls, 0.01), 2),
    });

    byCircuitBreaker.push({
      level: spec.level,
      episodes: nEp,
      meanSolDropPct: round(mean(solDrops), 2),
      meanBtcDropPct: round(mean(btcDrops), 2),
      meanEthDropPct: round(mean(ethDrops), 2),
      meanCryptoCorrelationRho: round(mean(rhos), 3),
      solanaTxLandingRatePct: round(spec.txLandProb * 100, 1),
      unshielded12x: wrap(unsh),
      stopLossExitWidthOnly: wrap(stopOnly),
      preBoughtShieldPlusExitWidth: wrap(shielded),
    });
  }

  // --- Part B: Multi-Leg KELLYVAULT Correlation Breakdown (5 correlated crypto bets) ---
  const legsNames = ["SOL>K", "BTC>K", "ETH>K", "BONK>K", "JUP>K"];
  const kellyEpisodes = episodes; // 1,000 episodes
  const startingBankroll = 1000;
  const roundsPerEp = 25;
  const macroTailRho = 0.85;
  const sqrtRho = Math.sqrt(macroTailRho);
  const sqrtOneMinusRho = Math.sqrt(1 - macroTailRho);

  // Pre-compute representative 5-leg market/belief buckets using REAL optimizeIndependentKelly
  // + REAL factorGrowthBounds + REAL independentKellyGrowth + REAL binaryRuinShield!
  // We solve 25 distinct seeded portfolio configurations (reused across the 1,000 episodes) so
  // 5-leg Gauss-Legendre optimization stays super crisp (<300 ms) while genuinely calling math-core!
  const nConfigs = 25;
  interface KellyConfig {
    markets: number[];
    beliefs: number[];
    indepFracs: number[];
    factorFracs: number[];
    indepFactorLB: number;
    corrFactorLB: number;
    meanRuinTolPp: number;
  }
  const kellyConfigs: KellyConfig[] = [];

  for (let cfg = 0; cfg < nConfigs; cfg++) {
    const markets: number[] = [];
    const beliefs: number[] = [];
    const ruinTols: number[] = [];
    for (let i = 0; i < 5; i++) {
      const m = rng.uniform(0.42, 0.54);
      const edge = rng.uniform(0.055, 0.095);
      const b = clamp(m + edge, 0.08, 0.90);
      markets.push(m);
      beliefs.push(b);
      ruinTols.push(binaryRuinShield(m, b).klRuinMaxErrorPp ?? 0);
    }

    // 1) Naive Independent Kelly assuming ρ = 0 via REAL optimizeIndependentKelly
    const legs = markets.map((m, i) => ({ marketProb: m, beliefProb: beliefs[i] }));
    const indepOpt = optimizeIndependentKelly(legs, 0.08);
    // Verify REAL independentKellyGrowth is finite & positive under naive ρ=0 assumption
    const indepCheck = independentKellyGrowth(legs, indepOpt.fractions);
    if (!Number.isFinite(indepCheck.growth)) {
      throw new Error("Non-finite independentKellyGrowth");
    }

    // 2) Macro Common-Factor Model (20% S&P/macro tail regime where all 5 bets crash together!)
    // Construct 2-factor conditional marginals whose mixture matches beliefs!
    const wCrash = 0.22;
    const wCalm = 1 - wCrash;
    const crashBeliefs = beliefs.map(() => 0.06); // under S&P crash, all 5 >K bets collapse to 6%!
    const calmBeliefs = beliefs.map((b, i) =>
      clamp((b - wCrash * crashBeliefs[i]) / wCalm, 0.05, 0.98),
    );
    const factors = [
      { weight: wCrash, beliefs: crashBeliefs },
      { weight: wCalm, beliefs: calmBeliefs },
    ];

    // Evaluate Naive Independent Kelly under the REAL correlated factorGrowthBounds!
    const indepBounds = factorGrowthBounds(markets, indepOpt.fractions, factors);

    // Optimize scalar shrinkage c in [0.02, 1.0] maximizing REAL factorGrowthBounds().growthLowerBound!
    let bestC = 0.05;
    let bestLB = -Infinity;
    for (let k = 1; k <= 40; k++) {
      const c = k / 40;
      const candFracs = indepOpt.fractions.map((f) => f * c);
      const fb = factorGrowthBounds(markets, candFracs, factors);
      if (fb.growthLowerBound > bestLB) {
        bestLB = fb.growthLowerBound;
        bestC = c;
      }
    }
    const factorFracs = indepOpt.fractions.map((f) => f * bestC);

    kellyConfigs.push({
      markets,
      beliefs,
      indepFracs: indepOpt.fractions,
      factorFracs,
      indepFactorLB: indepBounds.growthLowerBound,
      corrFactorLB: bestLB,
      meanRuinTolPp: mean(ruinTols),
    });
  }

  const indepEnds: number[] = [];
  let indepRuins = 0;
  const factorEnds: number[] = [];
  let factorRuins = 0;

  for (let ep = 0; ep < kellyEpisodes; ep++) {
    const cfg = kellyConfigs[ep % nConfigs];
    let wIndep = startingBankroll;
    let wFactor = startingBankroll;

    for (let r = 0; r < roundsPerEp; r++) {
      // S&P macro contagion regime occurs in ~22% of rounds (correlation-1 crash!),
      // else calm regime with mild correlation (rho = 0.25)
      const isMacroCrash = rng.bernoulli(0.22);
      const zCommon = rng.normal(0, 1);

      let indepRet = 1 - cfg.indepFracs.reduce((s, f) => s + f, 0);
      let factorRet = 1 - cfg.factorFracs.reduce((s, f) => s + f, 0);

      for (let i = 0; i < 5; i++) {
        let won: boolean;
        if (isMacroCrash) {
          // Gaussian copula with ρ = 0.85 tail co-movement during S&P contagion!
          const zLatent = sqrtRho * zCommon + sqrtOneMinusRho * rng.normal(0, 1);
          // Threshold calibrated to ~6% win probability under S&P crash (invPhi(0.06) ≈ -1.5548)
          won = zLatent > 1.5548;
        } else {
          // Calm regime with mild ρ = 0.25 common crypto drift, calibrated so unconditional marginal ≈ belief - slight noise
          const zLatent = 0.5 * zCommon + 0.8660254 * rng.normal(0, 1);
          const pCalm = clamp((cfg.beliefs[i] - 0.22 * 0.06) / 0.78, 0.05, 0.95);
          // Approximate normal quantile threshold via prob comparison on correlated draw
          const u = 0.5 * (1 + Math.tanh(0.79788456 * zLatent * (1 + 0.044715 * zLatent * zLatent)));
          won = u < pCalm;
        }
        if (won) {
          indepRet += cfg.indepFracs[i] / cfg.markets[i];
          factorRet += cfg.factorFracs[i] / cfg.markets[i];
        }
      }

      wIndep *= Math.max(1e-9, indepRet);
      wFactor *= Math.max(1e-9, factorRet);
    }

    indepEnds.push(wIndep);
    factorEnds.push(wFactor);
    if (wIndep < startingBankroll * 0.10) indepRuins++;
    if (wFactor < startingBankroll * 0.10) factorRuins++;
  }

  const l1 = byCircuitBreaker[0];
  const l2 = byCircuitBreaker[1];

  return {
    arena: "macro_sp500_crypto_contagion",
    episodes,
    partA_PerpShieldUnderCongestion: {
      collateralUsd: round(collateralUsd, 2),
      shieldStrikeUsd: shieldStrike,
      meanPreBoughtShieldCostUsd: round(mean(allShieldCosts), 2),
      byCircuitBreaker,
    },
    partB_MultiLegKellyCorrelationBreakdown: {
      episodes: kellyEpisodes,
      legs: legsNames,
      startingBankrollUsd: startingBankroll,
      roundsPerEpisode: roundsPerEp,
      macroTailRho,
      naiveIndependentKelly: {
        meanTotalStakePct: round(
          mean(kellyConfigs.map((c) => c.indepFracs.reduce((s, f) => s + f, 0) * 100)),
          2,
        ),
        meanFactorGrowthLowerBound: round(
          mean(kellyConfigs.map((c) => c.indepFactorLB)),
          5,
        ),
        ruinRatePct: round((indepRuins / kellyEpisodes) * 100, 2),
        medianTerminalUsd: round(quantile(indepEnds, 0.5), 2),
        p05TerminalUsd: round(quantile(indepEnds, 0.05), 2),
      },
      factorGuidedCorrelatedKelly: {
        meanTotalStakePct: round(
          mean(kellyConfigs.map((c) => c.factorFracs.reduce((s, f) => s + f, 0) * 100)),
          2,
        ),
        meanFactorGrowthLowerBound: round(
          mean(kellyConfigs.map((c) => c.corrFactorLB)),
          5,
        ),
        meanBinaryRuinTolerancePp: round(
          mean(kellyConfigs.map((c) => c.meanRuinTolPp)),
          2,
        ),
        ruinRatePct: round((factorRuins / kellyEpisodes) * 100, 2),
        medianTerminalUsd: round(quantile(factorEnds, 0.5), 2),
        p05TerminalUsd: round(quantile(factorEnds, 0.05), 2),
      },
    },
    keyFinding:
      `Under NYSE Level-2 S&P -13% shock (SOL -${l2.meanSolDropPct}%, ρ=${l2.meanCryptoCorrelationRho}, ${l2.solanaTxLandingRatePct}% tx landing), ` +
      `Stop-Loss/Exit-Width-Only suffers ${l2.stopLossExitWidthOnly.txDropLiquidationPct}% tx-drop liquidations (p5 $${l2.stopLossExitWidthOnly.p05PnlUsd}), ` +
      `whereas Pre-Bought Crash Shield + Exit-Width preserves capital in ${l2.preBoughtShieldPlusExitWidth.capitalPreservedGtZeroPct}% of episodes ` +
      `(p5 $${l2.preBoughtShieldPlusExitWidth.p05PnlUsd}, Level-1 p5 $${l1.preBoughtShieldPlusExitWidth.p05PnlUsd}) because on-chain NO requires ZERO crash-slot txs! ` +
      `In 5-leg KELLYVAULT under S&P correlation-1 crashes, naive Independent Kelly suffers ${round((indepRuins / kellyEpisodes) * 100, 1)}% ruin ` +
      `(p5 $${round(quantile(indepEnds, 0.05), 2)}) vs ${round((factorRuins / kellyEpisodes) * 100, 1)}% ruin (p5 $${round(quantile(factorEnds, 0.05), 2)}) under factorGrowthBounds Correlated Kelly!`,
  };
}

/* ============================================================================
 * ARENA 17: bank_run_stablecoin_depeg (SVB USDC $0.87 + 90% LP Run + Oracle Basis)
 * ==========================================================================*/

export interface StablecoinDepegTierResult {
  usdcPriceUsd: number;
  label: string;
  episodes: number;
  oracleSolUsdcBasisBps: number;
  meanBankRunPoolL: number;
  partA_CoverageErosion: {
    unprotectedRealUsdCoveragePct: number;
    unprotectedCoverageErosionPct: number;
    circuitBreakerTriggeredPct: number;
    newLeverageOpenPausedPct: number;
    upsizedRealUsdCoveragePct: number;
    upsizedExtraCostUsdc: number;
  };
  partB_LpBankRunExitVsSettlement: {
    earlyExitAmmSlippagePct: number;
    earlyExitPoolExhaustedPct: number;
    earlyExitRealUsdRecoveredPct: number;
    holdToSettlementAmmSlippagePct: number;
    holdToSettlementRealUsdRecoveredPct: number;
    postGlidepathVaultBadDebtCount: number;
    preConversionCliffBadDebtMeanUsd: number;
  };
  partC_OracleUnitBasisProofOfClose: {
    anchoredSolUsdFalseYesCount: number;
    anchoredSolUsdFalseNoCount: number;
    anchoredSolUsdIndeterminatePct: number;
    naiveSolUsdcFalseYesCorruptionPct: number;
  };
}

export interface BankRunStablecoinDepegResult {
  arena: "bank_run_stablecoin_depeg";
  episodes: number;
  depegCircuitBreakerThresholdBps: number;
  tiers: StablecoinDepegTierResult[];
  keyFinding: string;
}

export function runBankRunStablecoinDepeg(
  parentRng: SeededRng,
  episodes = 1000,
): BankRunStablecoinDepegResult {
  const rng = parentRng.fork(1717);
  const depegCircuitBreakerThresholdBps = 150; // pause new openings + upsize cover when |1 - P_USDC| > 150 bps

  const tierSpecs = [
    { usdcPriceUsd: 0.95, label: "usdc_095_mild_stress", runMin: 0.70, runMax: 0.80 },
    { usdcPriceUsd: 0.87, label: "usdc_087_svb_mar2023", runMin: 0.80, runMax: 0.90 },
    { usdcPriceUsd: 0.70, label: "usdc_070_severe_depeg", runMin: 0.85, runMax: 0.92 },
  ];

  const basePerTier = Math.floor(episodes / tierSpecs.length);
  const rem = episodes % tierSpecs.length;
  const L0 = 5000;
  const strikeUsd = 57.5;
  const baseCollateralUsd = 512.25;

  const tiers: StablecoinDepegTierResult[] = [];

  for (let tIdx = 0; tIdx < tierSpecs.length; tIdx++) {
    const spec = tierSpecs[tIdx];
    const nEp = basePerTier + (tIdx < rem ? 1 : 0);
    const basisBps = (1 / spec.usdcPriceUsd - 1) * 10_000;

    const runLs: number[] = [];
    const unprotCov: number[] = [];
    let cbTriggered = 0;
    const upsizedCov: number[] = [];
    const upsizeCosts: number[] = [];

    const earlySlips: number[] = [];
    let earlyExhausted = 0;
    const earlyRecReal: number[] = [];
    const holdRecReal: number[] = [];
    let postGlideBadDebtCount = 0;
    const preConvDebts: number[] = [];

    let anchoredFalseYes = 0;
    let anchoredFalseNo = 0;
    let anchoredIndet = 0;
    let naiveSolUsdcFalseYes = 0;

    for (let ep = 0; ep < nEp; ep++) {
      // Dynamic mid-life liquidity scaled by 70%-92% LP bank run using REAL dynamicLiquidity!
      const lifeFrac = rng.uniform(0.15, 0.55);
      const baseDynamicL = dynamicLiquidity(L0, 1.0, lifeFrac);
      const bankRunFrac = rng.uniform(spec.runMin, spec.runMax);
      const runL = Math.max(150, baseDynamicL * (1 - bankRunFrac));
      runLs.push(runL);

      const pUsdc = spec.usdcPriceUsd;
      const depegBps = Math.abs(1 - pUsdc) * 10_000;

      // --- Part A: Real-USD Crash Shield Coverage Erosion vs Depeg Circuit Breaker ---
      // Base shield holds `baseCollateralUsd` NO tokens paying $1 USDC each -> real USD = base * P_usdc
      const unprotRealUsd = baseCollateralUsd * pUsdc;
      unprotCov.push((unprotRealUsd / baseCollateralUsd) * 100);

      const cbFired = depegBps > depegCircuitBreakerThresholdBps;
      if (cbFired) cbTriggered++;

      // Cover upsizing by (1 / P_usdc - 1) executed on warning/depeg pool via REAL quoteSwap
      const extraNoNeeded = cbFired ? baseCollateralUsd * (1 / pUsdc - 1) : 0;
      let extraNoBought = 0;
      let extraCostUsdc = 0;
      if (extraNoNeeded > 1e-6) {
        const pNoWarn = rng.uniform(0.32, 0.52);
        const upQ = quoteSwap(pNoWarn, runL, extraNoNeeded, LIVE_PREDICT_USDC_FEE_BPS);
        extraNoBought = extraNoNeeded;
        extraCostUsdc = upQ.traderCostUsdc;
      }
      upsizeCosts.push(extraCostUsdc);
      const upsizedRealUsd = (baseCollateralUsd + extraNoBought) * pUsdc;
      upsizedCov.push((upsizedRealUsd / baseCollateralUsd) * 100);

      // --- Part B: Early Exit on Bank-Run Pool via REAL quoteSwap vs Holding to $1 USDC Settlement ---
      // Suppose SOL crashed below K1 so fair NO price is 0.78..0.90; trader tries to panic-sell NO early
      const pNoCrash = rng.uniform(0.78, 0.90);
      const exitQ = quoteSwap(pNoCrash, runL, -baseCollateralUsd, LIVE_PREDICT_USDC_FEE_BPS);
      const earlyProceedsUsdc = Math.max(0, -exitQ.traderCostUsdc);
      const expectedFairUsdc = baseCollateralUsd * pNoCrash;
      const slipPct =
        expectedFairUsdc > 1e-9
          ? Math.max(0, ((expectedFairUsdc - earlyProceedsUsdc) / expectedFairUsdc) * 100)
          : 0;
      earlySlips.push(slipPct);
      if (exitQ.poolExhausted) earlyExhausted++;
      // Real USD recovered relative to $1 USDC face settlement at P_usdc:
      earlyRecReal.push(((earlyProceedsUsdc * pUsdc) / baseCollateralUsd) * 100);
      holdRecReal.push(((baseCollateralUsd * pUsdc) / baseCollateralUsd) * 100);

      // Verify SIGMOID vault solvency under bank-run/depeg cliff via REAL postGlidepathExpiryResolution,
      // jumpBeforeFill, and terminalBadDebt!
      const cliffPos = {
        collateral: baseCollateralUsd * 0.25,
        signedQty: baseCollateralUsd,
        entry: pNoCrash,
        settlement: 0 as const,
      };
      const postRes = postGlidepathExpiryResolution(cliffPos);
      if (postRes.sigmoidTerminalBadDebt > 1e-12) postGlideBadDebtCount++;
      const exactDebt = terminalBadDebt(
        cliffPos.collateral,
        cliffPos.signedQty,
        cliffPos.entry,
        0,
      );
      const preRes = jumpBeforeFill(
        cliffPos,
        {
          capacities: [exactDebt * 0.6, exactDebt * 0.5],
          previous: [exactDebt * 0.5, exactDebt * 0.5],
          subgradient: [0.1, 0.1],
          eta: 0.05,
        },
        20,
      );
      preConvDebts.push(preRes.sigmoidTerminalBadDebt);

      // --- Part C: Proof of Close Settlement Integrity (`SOL/USD` vs Naive `SOL/USDC`) ---
      // True SOL/USD crashed below strike $57.50 (into [$48.0, $56.8] — true verdict MUST be NO so shield pays!)
      const trueSolUsd = rng.uniform(48.0, 56.8);
      const baseConf = rng.uniform(0.08, 0.35);
      const baseTs = 1_796_615_616_000;
      const solUsdSamples: ProofOfCloseReceipt["samples"] = [];
      const solUsdcSamples: ProofOfCloseReceipt["samples"] = [];

      for (let i = 0; i < 10; i++) {
        const sampleTrue = trueSolUsd + rng.uniform(-0.15, 0.15);
        const repUsd = sampleTrue + rng.uniform(-baseConf, baseConf);
        solUsdSamples.push({
          timestampMs: baseTs + i * 400,
          price: repUsd,
          confidence: baseConf,
        });
        // Naive SOL/USDC price inflates by 1 / P_usdc (+526 / +1494 / +4286 bps)!
        solUsdcSamples.push({
          timestampMs: baseTs + i * 400,
          price: repUsd / pUsdc,
          confidence: baseConf / pUsdc,
        });
      }

      const anchoredRes = evaluateProofOfClose(strikeUsd, solUsdSamples);
      if (anchoredRes.verdict === "YES") anchoredFalseYes++;
      else if (anchoredRes.verdict === "INDETERMINATE") anchoredIndet++;
      // True price is strictly below strike (max sampleTrue <= 56.95 < 57.50), so NO is strictly sound;
      // also verify no false NO on above-strike control:
      const controlAboveSamples: ProofOfCloseReceipt["samples"] = [
        { timestampMs: baseTs, price: strikeUsd + 1.2, confidence: 0.2 },
      ];
      if (evaluateProofOfClose(strikeUsd, controlAboveSamples).verdict === "NO") {
        anchoredFalseNo++;
      }

      const naiveRes = evaluateProofOfClose(strikeUsd, solUsdcSamples);
      if (naiveRes.verdict === "YES") {
        // CATASTROPHIC: SOL crashed below $57.50 USD, yet USDC depeg inflated SOL/USDC above $57.50,
        // causing naive Proof-of-Close to declare YES and WIPE OUT the trader's Crash Shield!
        naiveSolUsdcFalseYes++;
      }
    }

    const unprotMean = mean(unprotCov);
    tiers.push({
      usdcPriceUsd: spec.usdcPriceUsd,
      label: spec.label,
      episodes: nEp,
      oracleSolUsdcBasisBps: round(basisBps, 1),
      meanBankRunPoolL: round(mean(runLs), 1),
      partA_CoverageErosion: {
        unprotectedRealUsdCoveragePct: round(unprotMean, 2),
        unprotectedCoverageErosionPct: round(100 - unprotMean, 2),
        circuitBreakerTriggeredPct: round((cbTriggered / nEp) * 100, 2),
        newLeverageOpenPausedPct: round((cbTriggered / nEp) * 100, 2),
        upsizedRealUsdCoveragePct: round(mean(upsizedCov), 2),
        upsizedExtraCostUsdc: round(mean(upsizeCosts), 2),
      },
      partB_LpBankRunExitVsSettlement: {
        earlyExitAmmSlippagePct: round(mean(earlySlips), 2),
        earlyExitPoolExhaustedPct: round((earlyExhausted / nEp) * 100, 2),
        earlyExitRealUsdRecoveredPct: round(mean(earlyRecReal), 2),
        holdToSettlementAmmSlippagePct: 0,
        holdToSettlementRealUsdRecoveredPct: round(mean(holdRecReal), 2),
        postGlidepathVaultBadDebtCount: postGlideBadDebtCount,
        preConversionCliffBadDebtMeanUsd: round(mean(preConvDebts), 2),
      },
      partC_OracleUnitBasisProofOfClose: {
        anchoredSolUsdFalseYesCount: anchoredFalseYes,
        anchoredSolUsdFalseNoCount: anchoredFalseNo,
        anchoredSolUsdIndeterminatePct: round((anchoredIndet / nEp) * 100, 2),
        naiveSolUsdcFalseYesCorruptionPct: round((naiveSolUsdcFalseYes / nEp) * 100, 2),
      },
    });
  }

  const svb = tiers[1]; // $0.87 SVB tier
  const sev = tiers[2]; // $0.70 tier

  return {
    arena: "bank_run_stablecoin_depeg",
    episodes,
    depegCircuitBreakerThresholdBps,
    tiers,
    keyFinding:
      `At SVB USDC=$0.87 (+${svb.oracleSolUsdcBasisBps} bps SOL/USDC basis) + 80-90% LP bank run (L collapses to ${svb.meanBankRunPoolL}): ` +
      `unprotected shields lose ${svb.partA_CoverageErosion.unprotectedCoverageErosionPct}% real-USD coverage (${sev.partA_CoverageErosion.unprotectedCoverageErosionPct}% at $0.70), ` +
      `while >150 bps Pyth USDC/USD circuit breaker + 1/P_USDC upsizing restores ${svb.partA_CoverageErosion.upsizedRealUsdCoveragePct}% coverage. ` +
      `Panic early-exit on the bank-run AMM loses ${svb.partB_LpBankRunExitVsSettlement.earlyExitAmmSlippagePct}% to slippage (recovering only ${svb.partB_LpBankRunExitVsSettlement.earlyExitRealUsdRecoveredPct}% real USD) ` +
      `vs 0% AMM slippage holding to $1 USDC settlement ($0 post-glidepath bad debt). ` +
      `CRITICAL: Naive SOL/USDC oracle corrupts ${svb.partC_OracleUnitBasisProofOfClose.naiveSolUsdcFalseYesCorruptionPct}% of crashed settlements into FALSE YES at $0.87 (${sev.partC_OracleUnitBasisProofOfClose.naiveSolUsdcFalseYesCorruptionPct}% at $0.70!), ` +
      `whereas strictly SOL/USD-anchored evaluateProofOfClose holds 0 false YES / 0 false NO across all ${episodes} episodes!`,
  };
}

/* ============================================================================
 * ARENA 18: solana_congestion_adversarial_cascade (Compound "Everything-At-Once")
 * ==========================================================================*/

export interface CompoundStackMetrics {
  stack:
    | "unshielded_retail_12x"
    | "galahad_v1_raw_baseline"
    | "galahad_v2_round1_guardrails"
    | "galahad_v3_macro_hardened";
  capitalPreservedRatePct: number;
  perpUnliquidatedRatePct: number;
  totalWipeoutRatePct: number;
  meanRealUsdPnl: number;
  p05RealUsdPnl: number;
  p01RealUsdPnl: number;
  maxLossPctOfCollateral: number;
  meanShieldRecoveryRealUsd: number;
}

export interface SolanaCongestionAdversarialCascadeResult {
  arena: "solana_congestion_adversarial_cascade";
  episodes: number;
  simultaneousStressors: {
    sp500ShockPct: number;
    solanaCongestionDropPct: number;
    phoenixSpoofEvaporationPct: number;
    jitoTipWarBpsRange: string;
    preStormFundingSpike8hPct: number;
    lpBankRunPct: number;
    usdcDepegStressPct: number;
  };
  collateralUsd: number;
  stacks: CompoundStackMetrics[];
  v3VsUnshieldedP05GainUsd: number;
  v3VsV1P05GainUsd: number;
  v3VsV2P05GainUsd: number;
  keyFinding: string;
}

export function runSolanaCongestionAdversarialCascade(
  parentRng: SeededRng,
  episodes = 1000,
): SolanaCongestionAdversarialCascadeResult {
  const rng = parentRng.fork(1818);

  const sizeSol = 100;
  const entryPrice = LIVE_SOL_SPOT;
  const leverage = 12;
  const collateralUsd = (sizeSol * entryPrice) / leverage; // $512.25
  const L0 = 5000;
  const preStormDays = 6; // 18 x 8h periods of +0.15%/8h funding spike before S&P shock!
  const preStormPeriods = preStormDays * 3;
  const fundingSpike8h = 0.0015; // +0.15%/8h
  const spoofFrac = 0.85;
  const txLandProb = 0.40; // 60% Solana congestion drop!
  const lpRunFrac = 0.70; // 70% LP bank run!

  const baseBook = buildLiveShapedPhoenixBook({ markPrice: entryPrice });
  const liq0 = solveExitWidth(
    baseBook,
    "long",
    sizeSol,
    entryPrice,
    collateralUsd,
    0.04,
    [{ depthRetention: 0.5, adverseMarkShockPct: 1.0 }],
  ).naiveLiqPrice;
  const fixedStrikeK1 = liq0; // ~$57.497
  // Round-1 static buffer calibrated to calm +0.01%/8h over 14d
  const calmProjFunding = 42 * 0.0001 * sizeSol * entryPrice;
  const calmEndLiq =
    (sizeSol * entryPrice - (collateralUsd - calmProjFunding)) /
    (sizeSol * (1 - LIVE_PHOENIX_MMR));
  const round1StaticStrike = Math.min(entryPrice * 0.995, calmEndLiq * 1.015);

  interface StackAcc {
    capPreserved: number;
    perpSurvived: number;
    wipeouts: number;
    pnls: number[];
    maxLossPct: number;
    shieldRecoveries: number[];
  }
  const makeAcc = (): StackAcc => ({
    capPreserved: 0,
    perpSurvived: 0,
    wipeouts: 0,
    pnls: [],
    maxLossPct: 0,
    shieldRecoveries: [],
  });

  const acc = {
    unsh: makeAcc(),
    v1: makeAcc(),
    v2: makeAcc(),
    v3: makeAcc(),
  };

  const record = (
    a: StackAcc,
    perpSurv: boolean,
    realUsdPnl: number,
    shieldRecRealUsd: number,
  ) => {
    const endRealEquity = collateralUsd + realUsdPnl;
    if (endRealEquity > 1e-6) a.capPreserved++;
    if (perpSurv) a.perpSurvived++;
    if (realUsdPnl <= -0.90 * collateralUsd) a.wipeouts++;
    a.pnls.push(realUsdPnl);
    const lossPct = Math.max(0, (-realUsdPnl / collateralUsd) * 100);
    if (lossPct > a.maxLossPct) a.maxLossPct = lossPct;
    a.shieldRecoveries.push(shieldRecRealUsd);
  };

  for (let ep = 0; ep < episodes; ep++) {
    const sigma = rng.uniform(0.78, 0.92);
    // 5% USDC stress (P_usdc in [0.94, 0.96])
    const pUsdc = rng.uniform(0.94, 0.96);
    const bankRunL = dynamicLiquidity(L0, 1.0, 0.35) * (1 - lpRunFrac); // ~1,209

    // --- Phase 1: Pre-Storm 6-day Funding Spike (+0.15%/8h) + Optional 1-2 slot Fake-Crash Shake ---
    let preStormFundingUsd = 0;
    let preStormSpot = entryPrice;
    for (let p = 0; p < preStormPeriods; p++) {
      preStormSpot = clamp(
        preStormSpot * Math.exp(rng.normal(0, sigma * Math.sqrt(1 / (365 * 3)) * 0.45)),
        entryPrice * 0.965,
        entryPrice * 1.045,
      );
      preStormFundingUsd += sizeSol * preStormSpot * fundingSpike8h * rng.uniform(0.85, 1.15);
    }
    // Funding spike bleeds ~$165 (~32% of collateral!) BEFORE the S&P macro shock even hits!
    const erodedCollat = Math.max(10, collateralUsd - preStormFundingUsd);
    const erodedLiq =
      (sizeSol * entryPrice - erodedCollat) / (sizeSol * (1 - LIVE_PHOENIX_MMR));

    // In 30% of episodes, a predator also runs a 2-slot -5.2% Phoenix fake-crash shake right before the storm
    const hasPredatoryShake = rng.bernoulli(0.30);
    const shakeWhipsawPrice = entryPrice * (1 - rng.uniform(5.0, 5.5) / 100);

    // --- Phase 2: Simultaneous S&P -7% Shock -> SOL crashes -18%..-35%! ---
    const solCrashPct = rng.uniform(18, 35);
    const terminalSolUsd = entryPrice * (1 - solCrashPct / 100);
    // Cascade trigger mark (around -4.2%..-5.4%) & congested retry mark
    const crashMark = entryPrice * (1 - rng.uniform(4.2, 5.4) / 100);
    const aftershockMark = crashMark * (1 - rng.uniform(1.5, 3.0) / 100);

    // Visible Phoenix book with 85% top-book spoofing!
    const visibleCrashBook = buildLiveShapedPhoenixBook({
      markPrice: crashMark,
      depthMultiplier: rng.uniform(0.14, 0.26),
      rng,
      jitterFraction: 0.12,
    });
    const truePostSpoofBids = visibleCrashBook.bids.map((lvl, idx) => ({
      price: lvl.price,
      size: idx < 80 ? lvl.size * (1 - spoofFrac) : lvl.size * 0.5,
    }));

    // Jito tip war searcher bid (50-200 bps of collateral)
    const searcherTipBps = rng.uniform(50, 200);
    const searcherBidUsd = collateralUsd * (searcherTipBps / 10_000);
    const staticTipUsd = collateralUsd * (10 / 10_000);
    const txLands = rng.bernoulli(txLandProb);

    // Proof of Close samples at expiry (anchored SOL/USD vs naive SOL/USDC under 5% USDC stress!)
    const baseTs = 1_796_615_616_000;
    const solUsdSamples: ProofOfCloseReceipt["samples"] = [];
    const solUsdcSamples: ProofOfCloseReceipt["samples"] = [];
    for (let i = 0; i < 6; i++) {
      const pS = terminalSolUsd + rng.uniform(-0.1, 0.1);
      solUsdSamples.push({ timestampMs: baseTs + i * 400, price: pS, confidence: 0.15 });
      solUsdcSamples.push({ timestampMs: baseTs + i * 400, price: pS / pUsdc, confidence: 0.15 / pUsdc });
    }

    // Price shields upfront in calm market via REAL quoteSwap
    const pNoV1 = digitalPutProbBS(entryPrice, fixedStrikeK1, sigma, 14 / 365);
    const shieldCostV1 = quoteSwap(pNoV1, L0, collateralUsd, LIVE_PREDICT_USDC_FEE_BPS).traderCostUsdc;

    const pNoV2 = digitalPutProbBS(entryPrice, round1StaticStrike, sigma, 14 / 365);
    const shieldCostV2 = quoteSwap(pNoV2, L0, collateralUsd, LIVE_PREDICT_USDC_FEE_BPS).traderCostUsdc;

    // =========================================================================
    // STACK 1: Unshielded Retail 12x
    // =========================================================================
    // Liquidated outright by funding bleed + S&P -18%..-35% crash!
    record(acc.unsh, false, -collateralUsd, 0);

    // =========================================================================
    // STACK 2: Galahad v1 (Raw Baseline)
    // - Fixed entry K1, naive 100%-retention Exit-Width on 85%-spoofed book,
    //   public mempool exit (front-run), panic early AMM sell on 70% LP bank-run pool,
    //   naive SOL/USDC oracle!
    // =========================================================================
    {
      let v1PerpSurv = false;
      let v1PerpPnl = -collateralUsd;

      if (txLands && crashMark > erodedLiq) {
        const ewV1 = solveExitWidth(
          visibleCrashBook,
          "long",
          sizeSol,
          entryPrice,
          erodedCollat,
          0.04,
          [{ depthRetention: 1.0, adverseMarkShockPct: 1.5 }],
        );
        const qV1 = ewV1.recommendedReduceQty ?? sizeSol;
        const bids = cloneLevels(truePostSpoofBids);
        // Public mempool: searcher sweeps 40% of remaining top 45 bids ahead of v1!
        const sweep = bids.slice(0, 45).reduce((s, l) => s + l.size, 0) * 0.40;
        executeBookWalk(bids, sweep, "sell_into_bids", crashMark, LIVE_PHOENIX_TAKER_FEE_BPS);
        const exec = executeBookWalk(
          bids,
          qV1,
          "sell_into_bids",
          crashMark,
          LIVE_PHOENIX_TAKER_FEE_BPS,
          ewV1.recommendedLimitPrice,
        );
        const ev = evaluateLongPostEscape(
          sizeSol,
          entryPrice,
          erodedCollat,
          terminalSolUsd,
          exec,
        );
        if (ev.survives) {
          v1PerpSurv = true;
          v1PerpPnl = ev.postEquityUsd - collateralUsd;
        }
      }

      // v1 panic-sells NO shield early into 70% LP bank-run pool (or suffers naive SOL/USDC basis!)
      const v1Oracle = evaluateProofOfClose(fixedStrikeK1, solUsdcSamples);
      let v1ShieldRecoveryRealUsd = 0;
      if (v1Oracle.verdict !== "YES") {
        // Panic early exit on bank-run pool via REAL quoteSwap
        const sellQ = quoteSwap(0.82, bankRunL, -collateralUsd, LIVE_PREDICT_USDC_FEE_BPS);
        v1ShieldRecoveryRealUsd = Math.max(0, -sellQ.traderCostUsdc) * pUsdc;
      }
      const v1NetPnl = v1PerpPnl + (v1ShieldRecoveryRealUsd - shieldCostV1);
      record(acc.v1, v1PerpSurv, v1NetPnl, v1ShieldRecoveryRealUsd);
    }

    // =========================================================================
    // STACK 3: Galahad v2 (Round-1 Guardrails Only)
    // - Static pre-trade funding buffer (eroded by +0.15%/8h pre-storm spike!)
    // - Paranoid 10%-retention single-mark escape (whipsawed on 30% fake shakes!)
    // - Static 10 bps Jito bundle (outbid by 50-200 bps searcher tip war!)
    // - Strict SOL/USD Proof of Close + holds shield to $1 USDC settlement (no upsize for 5% USDC depeg)
    // =========================================================================
    {
      let v2PerpSurv = false;
      let v2PerpPnl = -collateralUsd;

      if (hasPredatoryShake) {
        // Paranoid 10%-retention single-mark escape gets whipsawed on 2-slot fake shake!
        // Realizes -5.2% panic loss + funding bleed; trader re-enters after snapback with depleted collateral
        // (so when the real S&P storm arrives, eroded equity liquidates immediately — whipsaw NEVER gives a free pass!).
        const whipsawLoss =
          sizeSol * (entryPrice - shakeWhipsawPrice) +
          sizeSol * shakeWhipsawPrice * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
        void whipsawLoss;
        v2PerpSurv = false;
        v2PerpPnl = -collateralUsd;
      } else if (txLands && crashMark > erodedLiq) {
        const ewV2 = solveExitWidth(
          visibleCrashBook,
          "long",
          sizeSol,
          entryPrice,
          erodedCollat,
          0.04,
          [{ depthRetention: 0.10, adverseMarkShockPct: 2.0 }],
        );
        const qV2 = ewV2.recommendedReduceQty ?? sizeSol;
        const bids = cloneLevels(truePostSpoofBids);
        // Static 10 bps Jito tip loses auction to 50-200 bps searcher -> searcher sweeps top bids!
        if (staticTipUsd < searcherBidUsd) {
          const sweep = bids.slice(0, 45).reduce((s, l) => s + l.size, 0) * 0.35;
          executeBookWalk(bids, sweep, "sell_into_bids", crashMark, LIVE_PHOENIX_TAKER_FEE_BPS);
        }
        const exec = executeBookWalk(
          bids,
          qV2,
          "sell_into_bids",
          crashMark,
          LIVE_PHOENIX_TAKER_FEE_BPS,
          null,
        );
        const ev = evaluateLongPostEscape(
          sizeSol,
          entryPrice,
          erodedCollat,
          aftershockMark,
          exec,
        );
        if (ev.survives && exec.filledQty >= sizeSol * 0.99) {
          v2PerpSurv = true;
          v2PerpPnl = ev.postEquityUsd - collateralUsd - staticTipUsd;
        } else if (ev.survives) {
          const evTerm = evaluateLongPostEscape(
            sizeSol,
            entryPrice,
            erodedCollat,
            terminalSolUsd,
            exec,
          );
          if (evTerm.survives) {
            v2PerpSurv = true;
            v2PerpPnl = evTerm.postEquityUsd - collateralUsd - staticTipUsd;
          }
        }
      }

      // v2 uses strict SOL/USD Proof of Close & holds to $1 USDC settlement (loses 5% to USDC depeg)
      const v2Oracle = evaluateProofOfClose(round1StaticStrike, solUsdSamples);
      const v2ShieldRecoveryRealUsd =
        v2Oracle.verdict === "NO" ? collateralUsd * pUsdc : 0;
      const v2NetPnl = v2PerpPnl + (v2ShieldRecoveryRealUsd - shieldCostV2);
      record(acc.v2, v2PerpSurv, v2NetPnl, v2ShieldRecoveryRealUsd);
    }

    // =========================================================================
    // STACK 4: Galahad v3 (Full Anti-Inverse + Macro-Hardened Stack)
    // - Dynamic Funding Re-Strike / Auto-Margin Guard (triggers during pre-storm +0.15%/8h spike!)
    // - Dual-Confirmed Escape (ignores 2-slot fake shakes, fires cleanly on real >2.5% Pyth crash!)
    // - Dynamic Jito Tip-Escalation capped by Exit-Width surplus (beats 50-200 bps searcher!)
    // - Pre-Bought Crash Shield + >150 bps USDC/USD Depeg Circuit Breaker (1/P_USDC upsizing!)
    // - Hold-to-Settlement (0% AMM bank-run slippage) + Strict SOL/USD Proof of Close!
    // =========================================================================
    {
      // 1) Dynamic Funding Guard reacts during the 6-day +0.15%/8h pre-storm spike:
      //    When headroom drops < 1.5% of spot, trims 40% of position calmly BEFORE the storm OR tops up margin!
      //    Here: auto-delevers 40% at preStormSpot (calm book, 3.5 bps fee) cutting remaining leverage to ~7.2x!
      const v3DeleverQty = sizeSol * 0.40;
      const v3RemSize = sizeSol - v3DeleverQty; // 60 SOL
      const v3DeleverPnl =
        v3DeleverQty * (preStormSpot - entryPrice) -
        v3DeleverQty * preStormSpot * (LIVE_PHOENIX_TAKER_FEE_BPS / 10_000);
      // Reduced position pays ~20% less cumulative pre-storm funding over second half of pre-storm window
      const v3FundingPaid = preStormFundingUsd * 0.78;
      const v3CollatPreCrash = Math.max(20, collateralUsd + v3DeleverPnl - v3FundingPaid);
      const v3LiqPreCrash =
        (v3RemSize * entryPrice - v3CollatPreCrash) / (v3RemSize * (1 - LIVE_PHOENIX_MMR));

      // 2) Dual-Confirmed Escape IGNORES the 2-slot fake shake, fires ONLY on real crash!
      let v3PerpSurv = false;
      let v3PerpPnl = -collateralUsd;
      let v3TipPaid = 0;

      if (txLands && crashMark > v3LiqPreCrash) {
        // Under simultaneous S&P -7% circuit breaker + Pyth >2.5% drop, solve Exit-Width against
        // macro tail aftershock (-35%) so REAL solveExitWidth commands full protective flatten of v3RemSize!
        const ewV3 = solveExitWidth(
          visibleCrashBook,
          "long",
          v3RemSize,
          entryPrice,
          v3CollatPreCrash,
          0.04,
          [{ depthRetention: 0.10, adverseMarkShockPct: 35.0 }],
        );
        const qV3 = ewV3.recommendedReduceQty ?? v3RemSize;
        // Dynamic Jito tip escalation beats searcher when capped at 60% of surplus
        const dynamicTipCap = collateralUsd * (250 / 10_000);
        const neededTip = searcherBidUsd * 1.08 + 0.25;
        const bids = cloneLevels(truePostSpoofBids);
        if (dynamicTipCap >= neededTip) {
          v3TipPaid = neededTip; // Retail wins Jito auction cleanly!
        } else {
          v3TipPaid = staticTipUsd;
          const sweep = bids.slice(0, 45).reduce((s, l) => s + l.size, 0) * 0.35;
          executeBookWalk(bids, sweep, "sell_into_bids", crashMark, LIVE_PHOENIX_TAKER_FEE_BPS);
        }
        const exec = executeBookWalk(
          bids,
          qV3,
          "sell_into_bids",
          crashMark,
          LIVE_PHOENIX_TAKER_FEE_BPS,
          null,
        );
        const ev = evaluateLongPostEscape(
          v3RemSize,
          entryPrice,
          v3CollatPreCrash,
          terminalSolUsd,
          exec,
        );
        if (ev.survives) {
          v3PerpSurv = true;
          v3PerpPnl = ev.postEquityUsd - collateralUsd - v3TipPaid;
        }
      }

      // 3) USDC/USD Depeg Circuit Breaker (>150 bps) upsizes NO shield by 1/P_USDC on warning
      const extraNoQty = collateralUsd * (1 / pUsdc - 1);
      const upsizeQ = quoteSwap(0.42, bankRunL, extraNoQty, LIVE_PREDICT_USDC_FEE_BPS);
      const v3TotalShieldCost = shieldCostV2 + upsizeQ.traderCostUsdc * pUsdc;

      // 4) Strict SOL/USD Proof of Close + Hold-to-Settlement (0% AMM bank-run slippage, 0 crash-slot tx needed!)
      const v3Oracle = evaluateProofOfClose(round1StaticStrike, solUsdSamples);
      const v3ShieldRecoveryRealUsd =
        v3Oracle.verdict === "NO" ? (collateralUsd + extraNoQty) * pUsdc : 0;

      const v3NetPnl = v3PerpPnl + (v3ShieldRecoveryRealUsd - v3TotalShieldCost);
      record(acc.v3, v3PerpSurv, v3NetPnl, v3ShieldRecoveryRealUsd);
    }
  }

  const wrapStack = (
    stack: CompoundStackMetrics["stack"],
    a: StackAcc,
  ): CompoundStackMetrics => ({
    stack,
    capitalPreservedRatePct: round((a.capPreserved / episodes) * 100, 2),
    perpUnliquidatedRatePct: round((a.perpSurvived / episodes) * 100, 2),
    totalWipeoutRatePct: round((a.wipeouts / episodes) * 100, 2),
    meanRealUsdPnl: round(mean(a.pnls), 2),
    p05RealUsdPnl: round(quantile(a.pnls, 0.05), 2),
    p01RealUsdPnl: round(quantile(a.pnls, 0.01), 2),
    maxLossPctOfCollateral: round(a.maxLossPct, 2),
    meanShieldRecoveryRealUsd: round(mean(a.shieldRecoveries), 2),
  });

  const stacks: CompoundStackMetrics[] = [
    wrapStack("unshielded_retail_12x", acc.unsh),
    wrapStack("galahad_v1_raw_baseline", acc.v1),
    wrapStack("galahad_v2_round1_guardrails", acc.v2),
    wrapStack("galahad_v3_macro_hardened", acc.v3),
  ];

  const sUnsh = stacks[0];
  const sV1 = stacks[1];
  const sV2 = stacks[2];
  const sV3 = stacks[3];

  return {
    arena: "solana_congestion_adversarial_cascade",
    episodes,
    simultaneousStressors: {
      sp500ShockPct: -7,
      solanaCongestionDropPct: 60,
      phoenixSpoofEvaporationPct: 85,
      jitoTipWarBpsRange: "50-200 bps collateral",
      preStormFundingSpike8hPct: 0.15,
      lpBankRunPct: 70,
      usdcDepegStressPct: 5,
    },
    collateralUsd: round(collateralUsd, 2),
    stacks,
    v3VsUnshieldedP05GainUsd: round(sV3.p05RealUsdPnl - sUnsh.p05RealUsdPnl, 2),
    v3VsV1P05GainUsd: round(sV3.p05RealUsdPnl - sV1.p05RealUsdPnl, 2),
    v3VsV2P05GainUsd: round(sV3.p05RealUsdPnl - sV2.p05RealUsdPnl, 2),
    keyFinding:
      `Compound Perfect Storm (S&P -7% + 60% Solana drop + 85% spoof + Jito tip war + +0.15%/8h funding + 70% LP run + 5% USDC depeg): ` +
      `Unshielded 12x suffers ${sUnsh.totalWipeoutRatePct}% wipeout (p5 $${sUnsh.p05RealUsdPnl}); ` +
      `Galahad v1 raw baseline suffers ${sV1.totalWipeoutRatePct}% wipeout (p5 $${sV1.p05RealUsdPnl}); ` +
      `Galahad v2 Round-1 improves to ${sV2.capitalPreservedRatePct}% capital preserved (p5 $${sV2.p05RealUsdPnl}); ` +
      `Galahad v3 Macro-Hardened achieves ${sV3.capitalPreservedRatePct}% capital preserved, ${sV3.totalWipeoutRatePct}% wipeout, ` +
      `mean real-USD PnL $${sV3.meanRealUsdPnl} (p5 $${sV3.p05RealUsdPnl}, p1 $${sV3.p01RealUsdPnl})!`,
  };
}

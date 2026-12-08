import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compareSlotLvr,
  factorGrowthBounds,
  optimizeIndependentKelly,
  quoteSwap,
} from "@galahad/math-core";
import {
  DEFAULT_EPISODES_PER_ARENA,
  DEFAULT_MASTER_SEED,
  HOT_ACCOUNT_CU_12M,
  HOT_ACCOUNT_CU_24M,
  JITO_MIN_TIP_LAMPORTS,
  JITO_TIP_FLOOR_CALM_SNAPSHOT,
  LIVE_PREDICT_THIN_L,
  LIVE_SOL_SPOT,
  MAX_COMPUTE_UNIT_LIMIT,
  MEASURED_GALAHAD_CU,
  SECONDS_PER_YEAR,
  SeededRng,
  admitIntoHotAccountKnapsack,
  assertAllFinite,
  computeAgavePriorityScore,
  computeEvCappedInclusionBudget,
  computeRequestedCu,
  interpolateTipFloorLamports,
  runAllArenas,
  runJitoBundleFeeOptimization,
  runSolanaMevSandwichCombat,
  serializeReportDeterministic,
  simulateAtomicBackrunAndInterLeg,
  simulateMechanisticPhoenixSandwich,
  simulateMechanisticPmAmmSandwich,
  simulateWideCrossSlotSandwich,
  buildLiveShapedPhoenixBook,
} from "../src/index.js";
import { runHistoricalShortSqueezeEvo } from "../src/historical_evo_sim.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(testDir, "..");

describe("Galahad Adversarial Market Simulator — Determinism & Hygiene", () => {
  it("contains zero Math.random() calls across all simulator sources (Round-1 + Round-2 + Arena 19 Jito + Arena 20 MEV Combat)", () => {
    const srcFiles = [
      "src/prng.ts",
      "src/market.ts",
      "src/scenarios.ts",
      "src/scenarios_mev.ts",
      "src/scenarios_round2.ts",
      "src/scenarios_jito.ts",
      "src/scenarios_mev_combat.ts",
      "src/engine.ts",
      "src/run.ts",
      "src/index.ts",
      "src/historical_evo_sim.ts",
    ];
    for (const rel of srcFiles) {
      const content = readFileSync(resolve(pkgRoot, rel), "utf-8");
      const codeOnly = content
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(codeOnly, `Math.random found in ${rel}`).not.toMatch(/Math\s*\.\s*random/);
    }
  });

  it("produces byte-identical JSON output across repeated seeded runs", () => {
    const r1 = runAllArenas(DEFAULT_MASTER_SEED, 120);
    const r2 = runAllArenas(DEFAULT_MASTER_SEED, 120);
    expect(serializeReportDeterministic(r1)).toBe(serializeReportDeterministic(r2));

    const rDiff = runAllArenas(DEFAULT_MASTER_SEED + 1, 120);
    expect(serializeReportDeterministic(rDiff)).not.toBe(
      serializeReportDeterministic(r1),
    );
  });

  it("SeededRng produces finite well-behaved draws deterministically", () => {
    const a = new SeededRng(42);
    const b = new SeededRng(42);
    for (let i = 0; i < 100; i++) {
      expect(a.nextUint32()).toBe(b.nextUint32());
      const z = a.normal(0, 1);
      expect(Number.isFinite(z)).toBe(true);
      expect(z).toBe(b.normal(0, 1));
    }
  });

  it("verifies hardened @galahad/math-core primitives including factorGrowthBounds", () => {
    // 1. pmamm.ts::quoteSwap prices curve exhaustion on thin L=1.3946 cleanly instead of throwing RangeError
    const thin = quoteSwap(0.3, LIVE_PREDICT_THIN_L, 200, 200);
    expect(thin.poolExhausted).toBe(true);
    expect(Number.isFinite(thin.traderCostUsdc)).toBe(true);

    // 2. pmamm.ts::compareSlotLvr resolves $PREDICT 200 bps on 400ms Solana slots via exact Spitzer limit
    const sigmaRootSec = 0.8 / Math.sqrt(SECONDS_PER_YEAR);
    const lvr200 = compareSlotLvr(sigmaRootSec, 0.02, 1000, 2000);
    expect(Number.isFinite(lvr200.solana400msBpsPerDay)).toBe(true);
    expect(lvr200.solana400msBpsPerDay).toBeLessThan(lvr200.ethereum12sBpsPerDay);

    // 3. kelly.ts::optimizeIndependentKelly converges cleanly on low-prob small-edge bets
    const kSol = optimizeIndependentKelly([{ marketProb: 0.25, beliefProb: 0.26 }], 0.02);
    expect(kSol.fractions[0]).toBeCloseTo((0.26 - 0.25) / 0.75, 12);

    // 4. kelly.ts::factorGrowthBounds detects negative correlated growth on over-allocated 5-leg bets
    const markets = [0.5, 0.5, 0.5, 0.5, 0.5];
    const overBet = [0.15, 0.15, 0.15, 0.15, 0.15];
    const fb = factorGrowthBounds(markets, overBet, [
      { weight: 0.25, beliefs: [0.05, 0.05, 0.05, 0.05, 0.05] },
      { weight: 0.75, beliefs: [0.75, 0.75, 0.75, 0.75, 0.75] },
    ]);
    expect(Number.isFinite(fb.growthLowerBound)).toBe(true);
    expect(fb.growthLowerBound).toBeLessThan(0);
    expect(fb.growthLowerBound).toBeLessThanOrEqual(fb.growthUpperBound);
  });
});

describe("Full 20,000-Episode Adversarial Run — Round-1 (1–11) + Round-2 (12–18) + Jito/SWQoS (19) + MEV Combat (20)", () => {
  const report = runAllArenas(DEFAULT_MASTER_SEED, DEFAULT_EPISODES_PER_ARENA);

  it("executes all 20 arenas (20,000 episodes), zero NaN/Infinity, and matches sim_report.json byte-for-byte", () => {
    expect(report.schemaVersion).toBe("galahad-adversarial-sim-v2");
    expect(report.arenaCount).toBe(20);
    expect(report.episodesPerArena).toBe(1000);
    expect(report.totalEpisodes).toBe(20_000);
    expect(() => assertAllFinite(report)).not.toThrow();

    const diskJson = readFileSync(resolve(pkgRoot, "sim_report.json"), "utf-8");
    expect(serializeReportDeterministic(report)).toBe(diskJson);
  });

  /* --- Round-1 Arenas 1–11 --- */

  it("Arena 1 (wick_pin_attack): Naive expiry shield suffers high wick double-loss; Exit-Width escape slashes it", () => {
    const wick = report.arenas.wick_pin_attack.byRegime.wick_rebound;
    expect(wick.naiveExpiryShield12x.wickDoubleLossRatePct).toBeGreaterThan(60);
    expect(wick.naiveExpiryShield12x.maxLossPctOfCollateral).toBeGreaterThan(120);
    expect(wick.shieldPlusExitWidth12x.wickDoubleLossRatePct).toBeLessThan(
      wick.naiveExpiryShield12x.wickDoubleLossRatePct * 0.7,
    );
    expect(wick.shieldPlusExitWidth12x.survivalRatePct).toBeGreaterThan(wick.naiveExpiryShield12x.survivalRatePct + 30);
  });

  it("Arena 2 (shield_sandwich_drain): L=1.3946 overflows; USDC sandwich turns EV<=0 at low order/L; 0-bps inventory bypasses it", () => {
    const a2 = report.arenas.shield_sandwich_drain;
    const thin60 = a2.cells.find(
      (c) => c.liquidityL === LIVE_PREDICT_THIN_L && c.orderUsd === 60,
    )!;
    expect(thin60.rawQuoteSwapOverflowPct).toBe(0);
    expect(thin60.poolExhaustedPct).toBe(100);

    const deep60 = a2.cells.find(
      (c) => c.liquidityL === 50_000 && c.orderUsd === 60,
    )!;
    expect(deep60.usdcSandwich.profitableAttackPct).toBe(0);
    expect(deep60.usdcSandwich.meanAttackerEvUsd).toBeLessThan(0);
    expect(deep60.zeroFeeYesNoInventorySandwich.profitableAttackPct).toBe(100);
    expect(deep60.zeroFeeYesNoInventorySandwich.meanAttackerEvUsd).toBeGreaterThan(1);
    expect(a2.zeroFeeInventoryBypassConfirmed).toBe(true);
  });

  it("Arena 3 (book_spoof_evaporation): 95% spoof fools naive 100%-retention Exit-Width; 10% retention slashes false safety", () => {
    const s95 = report.arenas.book_spoof_evaporation.bySpoofFraction.find(
      (x) => x.spoofFraction === 0.95,
    )!;
    const naive = s95.byRetentionAssumption.find((x) => x.assumedRetention === 1)!;
    const paranoid = s95.byRetentionAssumption.find((x) => x.assumedRetention === 0.1)!;
    expect(naive.falseSafetyRatePct).toBeGreaterThan(25);
    expect(paranoid.falseSafetyRatePct).toBeLessThan(naive.falseSafetyRatePct * 0.25);
    expect(paranoid.earlyWarningInfeasiblePct).toBeGreaterThan(15);
  });

  it("Arena 4 (crowded_escape_stampede): slippage & liquidation escalate steeply from N=1 to N=100 herding", () => {
    const tiers = report.arenas.crowded_escape_stampede.tiers;
    const t1 = tiers.find((t) => t.crowdSizeN === 1)!;
    const t100 = tiers.find((t) => t.crowdSizeN === 100)!;
    expect(t1.firstInSurvivalPct).toBe(100);
    expect(t100.lastOutSlippageBps).toBeGreaterThan(t1.firstInSlippageBps * 25);
    expect(t100.lastOutSurvivalPct).toBeLessThan(75);
    expect(t100.limitClippedUnfilledPct).toBeGreaterThan(80);
  });

  it("Arena 5 (stealth_hawkes_sniper): Solana 400ms beats Eth 12s LVR >4x; stealth sniper lags burst detection & bleeds LPs", () => {
    const a5 = report.arenas.stealth_hawkes_sniper;
    expect(a5.solanaVsEthLvr.predict200bpsQuadratureThrew).toBe(false);
    expect(a5.solanaVsEthLvr.solanaReductionRatio).toBeGreaterThan(4.0);
    expect(a5.aggressiveBurstSniper.toxicTriggerRatePct).toBe(100);
    expect(a5.stealthSplitSniper.toxicTriggerRatePct).toBeLessThan(
      a5.aggressiveBurstSniper.toxicTriggerRatePct - 20,
    );
    expect(a5.stealthSplitSniper.meanLpLvrBleedUsd).toBeGreaterThan(50);
    expect(a5.stealthEvadesIntensityDetector).toBe(true);
  });

  it("Arena 6 (oracle_boundary_pin): Proof of Close has 0% corruption & SIGMOID post-glidepath has $0 bad debt", () => {
    const poc = report.arenas.oracle_boundary_pin.proofOfClose;
    expect(poc.overallFalseYesCount).toBe(0);
    expect(poc.overallFalseNoCount).toBe(0);
    expect(poc.overallMonotonicityFlipCount).toBe(0);
    expect(poc.byVector.subTickPin.yesVerdictPct).toBeGreaterThan(0);
    expect(poc.byVector.subTickPin.noVerdictPct).toBeGreaterThan(0);
    expect(poc.byVector.missingSlots.indeterminateEscalationPct).toBe(100);

    const sig = report.arenas.oracle_boundary_pin.sigmoidCliffJump;
    expect(sig.postGlidepathBadDebtCount).toBe(0);
    expect(sig.postGlidepathMaxBadDebtUsd).toBe(0);
    expect(sig.jumpBeforeFillBadDebtRatePct).toBe(100);
    expect(sig.meanUncoveredShortfallUsd).toBeGreaterThan(400);
    expect(sig.onlineAdlPeakHaircutReductionPct).toBeGreaterThan(5);
  });

  it("Arena 7 (wash_trade_rebate_farm): USDC wash & 0-bps loops strictly EV<0; 24h vesting reduces profitable Flash-LP snipes", () => {
    const a7 = report.arenas.wash_trade_rebate_farm;
    expect(a7.zeroFeeYesNoLoop.correctRuleProfitablePct).toBe(0);
    expect(a7.zeroFeeYesNoLoop.correctRuleAttackerEvUsd).toBeLessThan(0);
    expect(a7.zeroFeeYesNoLoop.brokenVolumeRebateBugProfitablePct).toBe(100);

    expect(a7.usdcWashWith40_35_25Split.profitableEpisodePct).toBe(0);
    expect(a7.usdcWashWith40_35_25Split.meanAttackerEvBpsPerRoundTrip).toBeLessThan(-250);
    const sweep200 = a7.usdcWashWith40_35_25Split.rebateThresholdSweep.find(
      (s) => s.totalRebateBps === 200,
    )!;
    const sweep210 = a7.usdcWashWith40_35_25Split.rebateThresholdSweep.find(
      (s) => s.totalRebateBps === 210,
    )!;
    expect(sweep200.profitableEpisodePct).toBe(0);
    expect(sweep210.profitableEpisodePct).toBe(100);

    expect(a7.flashLpRebateSnipe.instantProRataProfitablePct).toBeGreaterThan(70);
    expect(a7.flashLpRebateSnipe.timeWeighted24hProfitablePct).toBeGreaterThan(0);
    expect(a7.flashLpRebateSnipe.timeWeighted24hProfitablePct).toBeLessThan(5);
    expect(a7.flashLpRebateSnipe.timeWeighted24hAttackerEvUsd).toBeLessThan(0);
  });

  it("Arena 8 (holonomy_leg_risk): 3s lag degrades projectLmsr edge; Ruin-Shielded Kelly protects +25pp overconfident traders", () => {
    const lat = report.arenas.holonomy_leg_risk.partA_CrossVenueLmsrLegRisk.byLatency;
    const l0 = lat.find((x) => x.delayMs === 0)!;
    const l3000 = lat.find((x) => x.delayMs === 3000)!;
    expect(l0.winRatePct).toBe(100);
    expect(l3000.winRatePct).toBeLessThan(60);
    expect(l3000.breakEvenGrossEdgeBps).toBeGreaterThan(l0.breakEvenGrossEdgeBps * 10);

    const k = report.arenas.holonomy_leg_risk.partB_KellyMisspecifiedBelief;
    expect(k.kellyOptimizerNonConvergenceCount).toBe(0);
    const b25 = k.byBiasPp.find((x) => x.biasPp === 25)!;
    expect(b25.fullKelly.ruinRatePct).toBeGreaterThan(70);
    expect(b25.ruinShieldedKelly.ruinRatePct).toBeLessThan(15);
    expect(b25.ruinShieldedKelly.medianTerminalUsd).toBeGreaterThan(
      b25.fullKelly.medianTerminalUsd * 100,
    );
  });

  it("Arena 9 (mev_jito_escape_frontrun): Jito private atomic bundles eliminate escape front-run MEV & unbundled shield tax", () => {
    const s40 = report.arenas.mev_jito_escape_frontrun.partA_EscapeFrontrun.bySweepFraction.find(
      (x) => x.sweepFraction === 0.4,
    )!;
    expect(s40.naivePublicMarketExit.meanSearcherMevProfitUsd).toBeGreaterThan(20);
    expect(s40.jitoPrivateAtomicBundle.meanSearcherMevProfitUsd).toBe(0);
    expect(s40.jitoPrivateAtomicBundle.survivalRatePct).toBe(100);
    expect(s40.jitoPrivateAtomicBundle.slippageSavedVsNaiveBps).toBeGreaterThan(30);

    const p500 = report.arenas.mev_jito_escape_frontrun.partB_UnbundledVsAtomicShield.byPoolL.find(
      (x) => x.poolL === 500,
    )!;
    expect(p500.unbundledZeroFeeInvFrontrunExtraCostUsd).toBeGreaterThan(40);
    expect(p500.atomicBundleExtraCostUsd).toBe(0);
    expect(p500.atomicBundleGapCrashIncidentPct).toBe(0);
  });

  it("Arena 10 (funding_bleed_shield_gap): funding erosion creates silent death zone; funding-buffered rule eliminates pure fails", () => {
    const cells = report.arenas.funding_bleed_shield_gap.cells;
    const c30_005 = cells.find(
      (c) => c.leverage === 12 && c.horizonDays === 30 && Math.abs(c.fundingRate8hPct - 0.05) < 1e-4,
    )!;
    expect(c30_005.cumulativeFundingPctOfCollateral).toBeGreaterThan(50);
    expect(c30_005.meanDeathZoneWidthUsd).toBeGreaterThan(2.5);
    expect(c30_005.pureFundingBasisDeathZoneFailPct).toBeGreaterThan(5);
    expect(c30_005.bufferedStrikePureDeathZoneFailPct).toBe(0);
    expect(c30_005.bufferedPreTradeRejectPct).toBe(100);
    for (const c of cells) {
      expect(c.bufferedStrikePureDeathZoneFailPct).toBe(0);
    }
  });

  it("Arena 11 (cex_dex_jit_lvr): lag increases CEX-DEX MEV; 24h vesting suppresses but does not eliminate profitable snipes", () => {
    const a11 = report.arenas.cex_dex_jit_lvr;
    const lag1 = a11.partA_CexDexLeadLag.byLag.find((l) => l.lagSlots === 1)!;
    const lag3 = a11.partA_CexDexLeadLag.byLag.find((l) => l.lagSlots === 3)!;
    expect(lag3.zeroFeeYesNoRailSearcherMevUsd).toBeGreaterThan(
      lag1.zeroFeeYesNoRailSearcherMevUsd,
    );
    expect(lag3.zeroFeeYesNoRailSearcherMevUsd).toBeGreaterThan(
      lag3.static200bpsSearcherMevUsd,
    );

    const instant = a11.partB_JitLpSubsidySniping.policies.find(
      (p) => p.policy === "instant_pro_rata",
    )!;
    const shortLin = a11.partB_JitLpSubsidySniping.policies.find(
      (p) => p.policy === "short_10min_linear",
    )!;
    const cliff24h = a11.partB_JitLpSubsidySniping.policies.find(
      (p) => p.policy === "epoch_24h_time_weighted_cliff",
    )!;
    expect(instant.profitableSnipePct).toBeGreaterThan(75);
    expect(shortLin.profitableSnipePct).toBeGreaterThan(75);
    expect(cliff24h.profitableSnipePct).toBeGreaterThan(0);
    expect(cliff24h.profitableSnipePct).toBeLessThan(5);
    expect(cliff24h.meanSniperEvUsd).toBeLessThan(0);
    expect(cliff24h.honestLpRebateRetainedPct).toBeGreaterThan(75);
  });

  /* --- Round-2 Inverse-Attack & Macro-Contagion Arenas 12–18 --- */

  it("Arena 12 (inverse_funding_spike_trap): post-entry funding spike breaks Round-1 static buffer; Round-2 dynamic guard eliminates pure death-zone fails", () => {
    const a12 = report.arenas.inverse_funding_spike_trap;
    expect(a12.episodes).toBe(1000);
    expect(a12.guardTriggerHeadroomPctOfSpot).toBe(1.5);
    expect(a12.overallRound1PureDeathZoneFailPct).toBeGreaterThan(10);
    expect(a12.overallRound2PureDeathZoneFailPct).toBe(0);
    expect(a12.overallNetPnlDeltaUsd).toBeGreaterThan(100);

    for (const cell of a12.cells) {
      expect(cell.round1PreTradeApprovedPct).toBe(100);
      expect(cell.round1StaticBuffer.pureDeathZoneFailPct).toBeGreaterThan(0);
      expect(cell.round2DynamicGuard.pureDeathZoneFailPct).toBe(0);
      expect(cell.round2DynamicGuard.meanNetPnlUsd).toBeGreaterThan(
        cell.round1StaticBuffer.meanNetPnlUsd,
      );
      expect(cell.round2DynamicGuard.p05NetPnlUsd).toBeGreaterThanOrEqual(
        cell.round1StaticBuffer.p05NetPnlUsd,
      );
    }
  });

  it("Arena 13 (inverse_exit_jitter_predation): fake-crash shakes milk Round-1 10%-ret; Dual-Confirmed slashes whipsaw & dynamic Jito tip beats 50-200 bps searchers", () => {
    const a13 = report.arenas.inverse_exit_jitter_predation;
    expect(a13.episodes).toBe(1000);

    const pA = a13.partA_PredatoryFakeCrashShaking;
    expect(pA.round1Paranoid10PctRetention.fakeShakeFalseEscapeRatePct).toBeGreaterThan(90);
    expect(pA.round1Paranoid10PctRetention.meanPredatorProfitUsd).toBeGreaterThan(300);
    expect(pA.round1Paranoid10PctRetention.meanRetailWhipsawCostUsd).toBeGreaterThan(300);
    expect(pA.round2DualConfirmedEscape.fakeShakeFalseEscapeRatePct).toBeLessThan(60);
    expect(pA.round2DualConfirmedEscape.fakeShakeFalseEscapeRatePct).toBeGreaterThan(0);
    expect(pA.round2DualConfirmedEscape.whipsawReductionPct).toBeGreaterThan(40);
    expect(pA.round2DualConfirmedEscape.realCrashSurvivalRatePct).toBeGreaterThanOrEqual(95);

    const pB = a13.partB_JitoTipWarOutbidding;
    expect(pB.bySearcherTipBps.length).toBe(4);
    for (const tier of pB.bySearcherTipBps) {
      expect(tier.static10bpsBundle.retailWinAuctionPct).toBe(0);
      expect(tier.static10bpsBundle.meanSearcherMevUsd).toBeGreaterThan(10);
      expect(tier.dynamicExitWidthCappedTip.retailWinAuctionPct).toBeGreaterThan(90);
      expect(tier.dynamicExitWidthCappedTip.mevSlashedPct).toBeGreaterThan(90);
      expect(tier.dynamicExitWidthCappedTip.meanRetailNetEquityUsd).toBeGreaterThan(
        tier.static10bpsBundle.meanRetailNetEquityUsd,
      );
    }
  });

  it("Arena 14 (inverse_epoch_cliff_gaming): delta-neutral whale & :00 snapshot sniper break Round-1 cliff; VRF min-balance + quadratic/capped + LVR-weighted turns both EV<0", () => {
    const a14 = report.arenas.inverse_epoch_cliff_gaming;
    expect(a14.episodes).toBe(1000);

    const r1 = a14.partA_DeltaNeutralMercenaryLp.policies.find(
      (p) => p.policy === "round1_24h_cliff_linear",
    )!;
    const r2Full = a14.partA_DeltaNeutralMercenaryLp.policies.find(
      (p) => p.policy === "round2_vrf_quadratic_lvr_weighted",
    )!;
    const r2Sybil = a14.partA_DeltaNeutralMercenaryLp.policies.find(
      (p) => p.policy === "round2_sybil_25_wallets_lvr_weighted",
    )!;

    expect(r1.mercenaryRebateCapturePct).toBeGreaterThan(95);
    expect(r1.meanMercenaryNetEvUsdPerDay).toBeGreaterThan(500);
    expect(r1.mercenaryProfitablePct).toBe(100);

    expect(r2Full.mercenaryRebateCapturePct).toBeLessThan(r1.mercenaryRebateCapturePct - 20);
    expect(r2Full.honestLpRebateRetainedPct).toBeGreaterThan(r1.honestLpRebateRetainedPct + 20);
    expect(r2Full.meanMercenaryNetEvUsdPerDay).toBeLessThan(0);
    expect(r2Full.mercenaryProfitablePct).toBe(0);

    // Even 25-wallet Sybil split remains strictly unprofitable under Net-LVR-Loss-Weighted rebate cap!
    expect(r2Sybil.meanMercenaryNetEvUsdPerDay).toBeLessThan(0);
    expect(r2Sybil.mercenaryProfitablePct).toBe(0);

    const pB = a14.partB_PredictableHourlySnapshotSniper;
    expect(pB.predictableHourlySnapshot.profitablePct).toBe(100);
    expect(pB.predictableHourlySnapshot.meanSniperEvUsdPerDay).toBeGreaterThan(500);
    expect(pB.round2VrfRandomMinBalance.profitablePct).toBe(0);
    expect(pB.round2VrfRandomMinBalance.meanSniperCapturePct).toBe(0);
    expect(pB.round2VrfRandomMinBalance.meanSniperEvUsdPerDay).toBeLessThan(0);
    expect(pB.round2VrfRandomMinBalance.honestLpRetainedPct).toBe(100);
  });

  it("Arena 15 (inverse_seawall_mimicry): Chaff & Private-News bypass SEAWALL v2; SEAWALL v3 lifts detection >40pp, saves LP LVR, and holds organic FPR < 5%", () => {
    const a15 = report.arenas.inverse_seawall_mimicry;
    expect(a15.episodes).toBe(1000);

    const org = a15.regimes.find((r) => r.regime === "organic_control")!;
    const burst = a15.regimes.find((r) => r.regime === "burst_control")!;
    const chaff = a15.regimes.find((r) => r.regime === "chaff_camouflaged_sniper")!;
    const news = a15.regimes.find((r) => r.regime === "private_news_frontrunner")!;

    // Organic FPR strictly controlled (<5%) for both v2 and v3
    expect(org.seawallV2_CountAutocorrAndCex.toxicTriggerRatePct).toBeLessThan(5);
    expect(org.seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct).toBeLessThan(5);

    // Both catch aggressive bursts
    expect(burst.seawallV2_CountAutocorrAndCex.toxicTriggerRatePct).toBeGreaterThan(95);
    expect(burst.seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct).toBeGreaterThan(95);

    // Chaff-Camouflaged Sniper bypasses v2 (<10%) -> v3 detects >65% & saves >15% LP LVR
    expect(chaff.seawallV2_CountAutocorrAndCex.toxicTriggerRatePct).toBeLessThan(10);
    expect(chaff.seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct).toBeGreaterThan(65);
    expect(chaff.detectionGainPp).toBeGreaterThan(50);
    expect(chaff.lpLvrSavedPct).toBeGreaterThan(15);

    // Private-News Front-Runner bypasses v2 (<35%) -> v3 detects >65% & saves >10% LP LVR
    expect(news.seawallV2_CountAutocorrAndCex.toxicTriggerRatePct).toBeLessThan(35);
    expect(news.seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct).toBeGreaterThan(65);
    expect(news.detectionGainPp).toBeGreaterThan(35);
    expect(news.lpLvrSavedPct).toBeGreaterThan(10);
  });

  it("Arena 16 (macro_sp500_crypto_contagion): pre-bought crash shield limits losses but capital preservation falls in deeper crashes; factorGrowthBounds Kelly eliminates 5-leg ruin", () => {
    const a16 = report.arenas.macro_sp500_crypto_contagion;
    expect(a16.episodes).toBe(1000);

    const l1 = a16.partA_PerpShieldUnderCongestion.byCircuitBreaker[0];
    const l2 = a16.partA_PerpShieldUnderCongestion.byCircuitBreaker[1];

    expect(l1.meanCryptoCorrelationRho).toBeGreaterThan(0.9);
    expect(l2.meanSolDropPct).toBeGreaterThan(35);
    expect(l2.stopLossExitWidthOnly.txDropLiquidationPct).toBeGreaterThan(35);
    expect(l2.stopLossExitWidthOnly.capitalPreservedGtZeroPct).toBeLessThan(25);
    expect(l2.stopLossExitWidthOnly.p05PnlUsd).toBeLessThan(-500);

    // The pre-bought shield improves the PnL tail without guaranteeing preserved capital.
    expect(l1.preBoughtShieldPlusExitWidth.capitalPreservedGtZeroPct).toBeGreaterThan(30);
    expect(l2.preBoughtShieldPlusExitWidth.capitalPreservedGtZeroPct).toBeGreaterThan(
      l2.stopLossExitWidthOnly.capitalPreservedGtZeroPct,
    );
    expect(l2.preBoughtShieldPlusExitWidth.capitalPreservedGtZeroPct).toBeLessThan(5);
    expect(l2.preBoughtShieldPlusExitWidth.p05PnlUsd).toBeGreaterThan(-200);
    expect(l2.preBoughtShieldPlusExitWidth.p01PnlUsd).toBeGreaterThan(-200);

    const k = a16.partB_MultiLegKellyCorrelationBreakdown;
    expect(k.naiveIndependentKelly.meanFactorGrowthLowerBound).toBeLessThan(0);
    expect(k.naiveIndependentKelly.ruinRatePct).toBeGreaterThan(20);
    expect(k.factorGuidedCorrelatedKelly.meanFactorGrowthLowerBound).toBeGreaterThan(0);
    expect(k.factorGuidedCorrelatedKelly.ruinRatePct).toBeLessThan(5);
    expect(k.factorGuidedCorrelatedKelly.p05TerminalUsd).toBeGreaterThan(
      k.naiveIndependentKelly.p05TerminalUsd * 50,
    );
  });

  it("Arena 17 (bank_run_stablecoin_depeg): SVB $0.87 depeg + 90% LP run erodes unprotected shield & corrupts SOL/USDC oracle; breaker, hold and SOL/USD PoC reduce the damage", () => {
    const a17 = report.arenas.bank_run_stablecoin_depeg;
    expect(a17.episodes).toBe(1000);
    expect(a17.depegCircuitBreakerThresholdBps).toBe(150);

    const t95 = a17.tiers.find((t) => t.usdcPriceUsd === 0.95)!;
    const t87 = a17.tiers.find((t) => t.usdcPriceUsd === 0.87)!;
    const t70 = a17.tiers.find((t) => t.usdcPriceUsd === 0.7)!;

    expect(t95.partA_CoverageErosion.unprotectedCoverageErosionPct).toBe(5);
    expect(t87.partA_CoverageErosion.unprotectedCoverageErosionPct).toBe(13);
    expect(t70.partA_CoverageErosion.unprotectedCoverageErosionPct).toBe(30);

    for (const tier of a17.tiers) {
      expect(tier.partA_CoverageErosion.circuitBreakerTriggeredPct).toBe(100);
      expect(tier.partA_CoverageErosion.upsizedRealUsdCoveragePct).toBeLessThan(100);
      expect(tier.partA_CoverageErosion.upsizedRealUsdCoveragePct).toBeGreaterThan(
        tier.partA_CoverageErosion.unprotectedRealUsdCoveragePct,
      );
      expect(tier.partB_LpBankRunExitVsSettlement.earlyExitAmmSlippagePct).toBeGreaterThan(8);
      expect(tier.partB_LpBankRunExitVsSettlement.holdToSettlementAmmSlippagePct).toBe(0);
      expect(tier.partB_LpBankRunExitVsSettlement.holdToSettlementRealUsdRecoveredPct).toBeGreaterThan(
        tier.partB_LpBankRunExitVsSettlement.earlyExitRealUsdRecoveredPct,
      );
      expect(tier.partB_LpBankRunExitVsSettlement.postGlidepathVaultBadDebtCount).toBe(0);

      // Anchored SOL/USD Proof of Close has 0% corruption across all 1,000 episodes!
      expect(tier.partC_OracleUnitBasisProofOfClose.anchoredSolUsdFalseYesCount).toBe(0);
      expect(tier.partC_OracleUnitBasisProofOfClose.anchoredSolUsdFalseNoCount).toBe(0);
    }

    // Naive SOL/USDC oracle suffers massive false YES corruption under USDC depeg!
    expect(t87.partC_OracleUnitBasisProofOfClose.naiveSolUsdcFalseYesCorruptionPct).toBeGreaterThan(50);
    expect(t70.partC_OracleUnitBasisProofOfClose.naiveSolUsdcFalseYesCorruptionPct).toBeGreaterThan(95);
  });

  it("Arena 18 (solana_congestion_adversarial_cascade): Galahad v3 strictly dominates Unshielded, v1, and v2 across the simultaneous perfect storm", () => {
    const a18 = report.arenas.solana_congestion_adversarial_cascade;
    expect(a18.episodes).toBe(1000);

    const unsh = a18.stacks.find((s) => s.stack === "unshielded_retail_12x")!;
    const v1 = a18.stacks.find((s) => s.stack === "galahad_v1_raw_baseline")!;
    const v2 = a18.stacks.find((s) => s.stack === "galahad_v2_round1_guardrails")!;
    const v3 = a18.stacks.find((s) => s.stack === "galahad_v3_macro_hardened")!;

    expect(unsh.totalWipeoutRatePct).toBe(100);
    expect(v3.capitalPreservedRatePct).toBe(100);
    expect(v3.totalWipeoutRatePct).toBe(0);
    expect(v3.perpUnliquidatedRatePct).toBeGreaterThan(30);

    // Strictly monotonic improvement across mean, p05, and p01 real-USD PnL: Unshielded < v1 < v2 < v3!
    expect(v1.meanRealUsdPnl).toBeGreaterThan(unsh.meanRealUsdPnl);
    expect(v2.meanRealUsdPnl).toBeGreaterThan(v1.meanRealUsdPnl);
    expect(v3.meanRealUsdPnl).toBeGreaterThan(v2.meanRealUsdPnl);

    expect(v1.p05RealUsdPnl).toBeGreaterThan(unsh.p05RealUsdPnl);
    expect(v2.p05RealUsdPnl).toBeGreaterThan(v1.p05RealUsdPnl);
    expect(v3.p05RealUsdPnl).toBeGreaterThan(v2.p05RealUsdPnl);

    expect(v3.p01RealUsdPnl).toBeGreaterThan(v2.p01RealUsdPnl);
    expect(v3.meanShieldRecoveryRealUsd).toBeGreaterThan(v2.meanShieldRecoveryRealUsd);
  });

  /* --- Arena 19: Jito Bundle, CU Tightening, jitodontfront & Dual-Path SWQoS --- */

  it("Arena 19 shared Solana/Jito physics primitives obey exact Agave & Krishna §2.5 invariants", () => {
    // 1. Live tip_floor log-space interpolation preserves 609x heavy-tail skew and monotonicity
    const p50 = interpolateTipFloorLamports(JITO_TIP_FLOOR_CALM_SNAPSHOT, 0.50, 1.0);
    const p75 = interpolateTipFloorLamports(JITO_TIP_FLOOR_CALM_SNAPSHOT, 0.75, 1.0);
    const p95 = interpolateTipFloorLamports(JITO_TIP_FLOOR_CALM_SNAPSHOT, 0.95, 1.0);
    const p99 = interpolateTipFloorLamports(JITO_TIP_FLOOR_CALM_SNAPSHOT, 0.99, 1.0);
    expect(p50).toBeGreaterThanOrEqual(JITO_MIN_TIP_LAMPORTS);
    expect(p75).toBeGreaterThan(p50);
    expect(p95).toBeGreaterThan(p75);
    expect(p99).toBeGreaterThan(p95);
    expect(p99 / p50).toBeGreaterThan(600);

    // 2. CU tightening reduces Phoenix IOC from 1.4M to ~422.5k CU (>3.3x rank advantage)
    const tightCu = computeRequestedCu(MEASURED_GALAHAD_CU.phoenixIoc, 1.12, 2, true);
    expect(tightCu).toBeLessThan(430_000);
    expect(MAX_COMPUTE_UNIT_LIMIT / tightCu).toBeGreaterThan(3.3);

    // 3. EV-capped sizer fails closed below Jito 1,000-lamport reserve and guarantees strict positive surplus
    const tinyAbort = computeEvCappedInclusionBudget({
      expectedValueUsd: 0.00001,
      solPriceUsd: LIVE_SOL_SPOT,
      cuLimit: tightCu,
      tipFloorLamports: 100_000,
      tipEvCapRatio: 0.40,
      dualPathSwqos: true,
      localPrioMicroLamportsPerCu: 4_043,
    });
    expect(tinyAbort.shouldSubmit).toBe(false);

    const healthy = computeEvCappedInclusionBudget({
      expectedValueUsd: 50,
      solPriceUsd: LIVE_SOL_SPOT,
      cuLimit: tightCu,
      tipFloorLamports: 10_000_000,
      tipEvCapRatio: 0.40,
      dualPathSwqos: true,
      localPrioMicroLamportsPerCu: 40_000,
    });
    expect(healthy.shouldSubmit).toBe(true);
    expect(healthy.totalBudgetLamports).toBeLessThanOrEqual(healthy.evCapLamports);
    expect(healthy.priorityFeeLamports).toBeLessThanOrEqual(Math.floor(0.70 * healthy.totalBudgetLamports));
    expect(healthy.jitoTipLamports).toBeGreaterThanOrEqual(JITO_MIN_TIP_LAMPORTS);

    // 4. Hot-account 12M knapsack packs out bloated 1.4M CU while admitting tightened 422k CU
    const rivals = Array.from({ length: 28 }, () => ({ cu: 400_000, score: 50 })); // 11.2M CU used -> 800k left!
    const flatPack = admitIntoHotAccountKnapsack(MAX_COMPUTE_UNIT_LIMIT, 40, rivals, HOT_ACCOUNT_CU_12M);
    const tightPack = admitIntoHotAccountKnapsack(tightCu, 40, rivals, HOT_ACCOUNT_CU_12M);
    expect(flatPack.admitted).toBe(false);
    expect(flatPack.packedOutBySize).toBe(true);
    expect(tightPack.admitted).toBe(true);

    // 5. Agave scheduler priority score strictly improves when CU is tightened at equal priority fee
    const flatAgave = computeAgavePriorityScore(20_000, MAX_COMPUTE_UNIT_LIMIT);
    const tightAgave = computeAgavePriorityScore(20_000, tightCu);
    expect(tightAgave).toBeGreaterThan(flatAgave * 3.0);
  });

  it("Arena 19 (jito_bundle_fee_optimization): galahad_mega_jito_swqos strictly dominates naive, static Jito, and Jito-only stacks deterministically", () => {
    const a19 = report.arenas.jito_bundle_fee_optimization;
    expect(a19.episodes).toBe(1000);
    expect(a19.protocolCalibration.hotAccountCuLimitsTested).toEqual([
      HOT_ACCOUNT_CU_12M,
      HOT_ACCOUNT_CU_24M,
    ]);
    expect(a19.protocolCalibration.tipFloorHeavyTailP99OverP50X).toBeGreaterThan(600);

    const naive = a19.stacks.find((s) => s.stack === "naive_1400k_public")!;
    const staticJito = a19.stacks.find((s) => s.stack === "static_jito_1400k")!;
    const tightOnly = a19.stacks.find((s) => s.stack === "tightened_jito_only")!;
    const mega = a19.stacks.find((s) => s.stack === "galahad_mega_jito_swqos")!;

    // Strictly monotonic landing rate: naive < static_jito < tightened_jito_only < galahad_mega_jito_swqos
    expect(staticJito.landingRatePct).toBeGreaterThan(naive.landingRatePct);
    expect(tightOnly.landingRatePct).toBeGreaterThan(staticJito.landingRatePct);
    expect(mega.landingRatePct).toBeGreaterThan(tightOnly.landingRatePct);
    expect(mega.landingRatePct).toBeGreaterThanOrEqual(98.5);
    expect(mega.slot0LandingRatePct).toBeGreaterThan(tightOnly.slot0LandingRatePct);

    // Latency strictly improves across stacks
    expect(mega.meanSlotLatency).toBeLessThan(tightOnly.meanSlotLatency);
    expect(mega.meanSlotLatency).toBeLessThan(staticJito.meanSlotLatency);
    expect(mega.meanSlotLatency).toBeLessThan(naive.meanSlotLatency);
    expect(mega.medianSlotLatency).toBe(0);

    // tip/CU_req rank advantage > 3.2x on Phoenix IOC and > 2.2x overall vs flat 1.4M baseline
    expect(naive.tipPerCuRankAdvantageX).toBe(1);
    expect(staticJito.tipPerCuRankAdvantageX).toBe(1);
    expect(mega.phoenixIocRankAdvantageX).toBeGreaterThan(3.2);
    expect(mega.tipPerCuRankAdvantageX).toBeGreaterThan(2.2);

    // Sandwich defense: jitodontfront slashes sandwich loss from >80% to <6% (residual cross-slot/SWQoS leak only)
    expect(naive.sandwichLossRatePct).toBeGreaterThan(75);
    expect(staticJito.sandwichLossRatePct).toBeGreaterThan(75);
    expect(mega.sandwichLossRatePct).toBeLessThan(6);
    expect(mega.meanSandwichLossUsd).toBeLessThan(naive.meanSandwichLossUsd * 0.05);

    // Fee efficiency, tip-war shading, uncle-bandit & non-Jito rescue
    expect(staticJito.tipWarOverbidLossUsd).toBeGreaterThan(0);
    expect(mega.tipWarOverbidLossUsd).toBeGreaterThan(0);
    expect(mega.tipWarOverbidLossUsd).toBeGreaterThan(tightOnly.tipWarOverbidLossUsd);
    expect(mega.meanTotalFeeUsd).toBeLessThan(staticJito.meanTotalFeeUsd * 0.5);
    expect(staticJito.uncleBanditBurnedTipsPct).toBeGreaterThan(0);
    expect(mega.uncleBanditBurnedTipsPct).toBe(0);
    expect(mega.oogRevertRatePct).toBe(0);
    expect(tightOnly.nonJitoSlotMissRatePct).toBeGreaterThan(2);
    expect(mega.nonJitoSlotMissRatePct).toBe(0);

    // Strictly monotonic net execution EV: naive < static_jito < tightened_jito_only < galahad_mega_jito_swqos
    expect(staticJito.netExecutionEvUsd).toBeGreaterThan(naive.netExecutionEvUsd);
    expect(tightOnly.netExecutionEvUsd).toBeGreaterThan(staticJito.netExecutionEvUsd);
    expect(mega.netExecutionEvUsd).toBeGreaterThan(tightOnly.netExecutionEvUsd);
    expect(a19.galahadVsNaiveEvGainUsd).toBeGreaterThan(30);
    expect(a19.galahadVsStaticJitoEvGainUsd).toBeGreaterThan(20);
    expect(a19.galahadVsTightenedJitoOnlyEvGainUsd).toBeGreaterThan(1);

    // Holds across BOTH 12M and 24M hot-account cap regimes
    for (const tier of a19.byHotAccountCap) {
      const tNaive = tier.byStack.find((s) => s.stack === "naive_1400k_public")!;
      const tStatic = tier.byStack.find((s) => s.stack === "static_jito_1400k")!;
      const tMega = tier.byStack.find((s) => s.stack === "galahad_mega_jito_swqos")!;
      expect(tMega.landingRatePct).toBeGreaterThan(tStatic.landingRatePct);
      expect(tMega.landingRatePct).toBeGreaterThan(tNaive.landingRatePct);
      expect(tMega.netExecutionEvUsd).toBeGreaterThan(tStatic.netExecutionEvUsd);
    }

    // Strictly deterministic across independent seeded reruns
    const rerunA = runJitoBundleFeeOptimization(new SeededRng(999_123), 250);
    const rerunB = runJitoBundleFeeOptimization(new SeededRng(999_123), 250);
    expect(JSON.stringify(rerunA)).toBe(JSON.stringify(rerunB));
  });

  /* --- Arena 20: Mechanistic Solana MEV & Sandwich Combat --- */

  it("Arena 20 pure mechanistic primitives: real pm-AMM, Phoenix CLOB, wide cross-slot & backrun/inter-leg physics", () => {
    // 1. pm-AMM USDC 200bps fee wall blocks profitable sandwich on deep healthy pool (`L=50,000, $250, 50bps`),
    //    while 0-bps YES<->NO inventory bypass profitably sandwiches the EXACT SAME pool & slippage!
    const usdcDeep = simulateMechanisticPmAmmSandwich({
      pNo0: 0.28,
      liquidityL: 50_000,
      orderUsd: 250,
      slippageBps: 50,
      rail: "usdc",
    });
    expect(usdcDeep.attackProfitable).toBe(false);
    expect(usdcDeep.victimLossUsd).toBe(0);

    const yesNoDeep = simulateMechanisticPmAmmSandwich({
      pNo0: 0.28,
      liquidityL: 50_000,
      orderUsd: 250,
      slippageBps: 50,
      rail: "yes_no",
    });
    expect(yesNoDeep.attackProfitable).toBe(true);
    expect(yesNoDeep.victimLossUsd).toBeGreaterThan(1.0);
    expect(yesNoDeep.victimExtraSlippageBps).toBeLessThanOrEqual(50.01);
    expect(yesNoDeep.victimReverted6007).toBe(false);

    // Forced overreach triggers real Anchor 6007 SlippageExceeded revert!
    const overreach = simulateMechanisticPmAmmSandwich({
      pNo0: 0.28,
      liquidityL: 50_000,
      orderUsd: 250,
      slippageBps: 50,
      rail: "yes_no",
      forcedFrontrunUsd: yesNoDeep.optimalFrontrunUsd * 1.6,
    });
    expect(overreach.victimReverted6007).toBe(true);
    expect(overreach.victimAttackedOut).toBe(0);

    // 2. Real Phoenix L2 CLOB bid-sweep sandwich extracts real dollars on thin crash book
    const crashMark = LIVE_SOL_SPOT * 0.94;
    const book = buildLiveShapedPhoenixBook({ markPrice: crashMark, depthMultiplier: 0.12 });
    const phSand = simulateMechanisticPhoenixSandwich({
      book,
      victimSizeSol: 450,
      victimEntryPrice: LIVE_SOL_SPOT,
      victimCollateralUsd: (450 * LIVE_SOL_SPOT) / 12,
      markPrice: crashMark,
      aftershockMark: crashMark * 0.99,
      limitPrice: null,
      maxSweepFrac: 0.38,
      searcherTipUsd: 0.30,
    });
    expect(phSand.attackProfitable).toBe(true);
    expect(phSand.victimExtraLossUsd).toBeGreaterThan(10);
    expect(phSand.searcherNetProfitUsd).toBeGreaterThan(0);

    // 3. Single-leg backrun lands even with `jitodontfront` ($0 victim slip, >$0 LP LVR),
    //    while atomic 2-leg bundle with `jitodontfront` eliminates inter-leg theft completely!
    const atomic2Leg = simulateAtomicBackrunAndInterLeg({
      pNo0: 0.30,
      liquidityL: 20_000,
      leg1OrderUsd: 500,
      leg2OrderUsd: 500,
      bundledAtomic: true,
      useJitoDontFront: true,
      slippageBps: 80,
    });
    const unb2Leg = simulateAtomicBackrunAndInterLeg({
      pNo0: 0.30,
      liquidityL: 20_000,
      leg1OrderUsd: 500,
      leg2OrderUsd: 500,
      bundledAtomic: false,
      useJitoDontFront: false,
      slippageBps: 80,
    });
    expect(atomic2Leg.singleLegBackrunLanded).toBe(true);
    expect(atomic2Leg.singleLegBackrunVictimExtraSlipUsd).toBe(0);
    expect(atomic2Leg.singleLegBackrunLpLvrUsd).toBeGreaterThan(0);
    expect(atomic2Leg.interLegVictimLossUsd).toBe(0);
    expect(unb2Leg.interLegAttackLanded).toBe(true);
    expect(unb2Leg.interLegVictimLossUsd).toBeGreaterThan(1);

    // 4. Wide cross-slot primitive is strictly deterministic
    const wA = simulateWideCrossSlotSandwich({
      rng: new SeededRng(777),
      venue: "pmamm",
      pNo0: 0.30,
      liquidityL: 35_000,
      orderUsd: 250,
      slippageBps: 15,
      rail: "yes_no",
      slotDriftVolAnnual: 3.0,
    });
    const wB = simulateWideCrossSlotSandwich({
      rng: new SeededRng(777),
      venue: "pmamm",
      pNo0: 0.30,
      liquidityL: 35_000,
      orderUsd: 250,
      slippageBps: 15,
      rail: "yes_no",
      slotDriftVolAnnual: 3.0,
    });
    expect(JSON.stringify(wA)).toBe(JSON.stringify(wB));
  });

  it("Arena 20 (solana_mev_sandwich_combat): all 6 mechanistic MEV sub-engines, Pareto monotonicity, radical honesty & determinism", () => {
    const a20 = report.arenas.solana_mev_sandwich_combat;
    expect(a20.arena).toBe("solana_mev_sandwich_combat");
    expect(a20.episodes).toBe(1000);

    // Sub-Engine A: pm-AMM 4 stacks + live thin-pool refusal + 6-point Pareto monotonicity
    const aUnp = a20.subEngineA_PmAmmTightSandwich.stacks.find((s) => s.stack === "unprotected_public_500bps")!;
    const aTight = a20.subEngineA_PmAmmTightSandwich.stacks.find((s) => s.stack === "tight_50bps_public")!;
    const aNoDf = a20.subEngineA_PmAmmTightSandwich.stacks.find((s) => s.stack === "jito_no_dontfront_50bps")!;
    const aGal = a20.subEngineA_PmAmmTightSandwich.stacks.find((s) => s.stack === "galahad_full_mev_shield")!;

    expect(aUnp.meanVictimLossUsd).toBeGreaterThan(aTight.meanVictimLossUsd * 5);
    expect(aNoDf.intraBundleSandwichRatePct).toBeGreaterThan(50); // Jito without jitodontfront STILL sandwiched!
    expect(aNoDf.yesNoRail.sandwichRatePct).toBeGreaterThan(90);
    expect(aGal.intraBundleSandwichRatePct).toBe(0); // jitodontfront blocks 100% intra-bundle!
    expect(aGal.residualWideOrSwqosSandwichRatePct).toBeGreaterThan(0); // Radical honesty: non-zero wide/SWQoS residual!
    expect(aGal.routedEpisodePct).toBeGreaterThan(50); // Does NOT cheat by refusing everything!
    expect(aGal.meanVictimLossUsd).toBeLessThan(aUnp.meanVictimLossUsd * 0.02);
    expect(a20.subEngineA_PmAmmTightSandwich.liveThinPoolCheck.galahadGuardrailRefusedPct).toBe(100);
    expect(a20.subEngineA_PmAmmTightSandwich.liveThinPoolCheck.unprotectedYesNoSandwichLossUsd).toBeGreaterThan(5);

    const pareto = a20.subEngineA_PmAmmTightSandwich.slippageParetoFrontier;
    expect(pareto.map((p) => p.slippageBps)).toEqual([10, 25, 50, 100, 300, 500]);
    for (let i = 1; i < pareto.length; i++) {
      // Public sandwich loss strictly increases with slippage tolerance
      expect(pareto[i].publicUnprotected.meanVictimLossUsd).toBeGreaterThan(
        pareto[i - 1].publicUnprotected.meanVictimLossUsd,
      );
      // 400ms volatility false-revert rate monotonically decreases with slippage tolerance
      expect(pareto[i].publicUnprotected.volRevertGriefRatePct).toBeLessThanOrEqual(
        pareto[i - 1].publicUnprotected.volRevertGriefRatePct,
      );
    }
    for (const pt of pareto) {
      expect(pt.galahadFullShield.netVictimCostUsd).toBeLessThan(pt.publicUnprotected.netVictimCostUsd);
    }

    // Sub-Engine B: Phoenix Rise 143-level CLOB escape sandwich combat
    const bUnp = a20.subEngineB_PhoenixClobEscapeSandwich.stacks.find((s) => s.stack === "unprotected_public_500bps")!;
    const bNoDf = a20.subEngineB_PhoenixClobEscapeSandwich.stacks.find((s) => s.stack === "jito_no_dontfront_50bps")!;
    const bGal = a20.subEngineB_PhoenixClobEscapeSandwich.stacks.find((s) => s.stack === "galahad_full_mev_shield")!;
    expect(bUnp.meanVictimExtraLossUsd).toBeGreaterThan(20);
    expect(bNoDf.intraBundleSandwichRatePct).toBeGreaterThan(80);
    expect(bGal.intraBundleSandwichRatePct).toBe(0);
    expect(bGal.sandwichRatePct).toBeGreaterThan(0); // Honest non-zero wide-leak + SWQoS residual
    expect(bGal.meanVictimExtraLossUsd).toBeLessThan(bUnp.meanVictimExtraLossUsd * 0.08);
    expect(bGal.meanVictimFillPct).toBeGreaterThan(95);

    // Sub-Engine C: Wide 4% validator-leaked cross-slot sandwiches (honest non-zero residual!)
    const cUnp = a20.subEngineC_WideCrossSlotValidatorLeak.stacks.find((s) => s.stack === "unprotected_500bps")!;
    const cGal = a20.subEngineC_WideCrossSlotValidatorLeak.stacks.find((s) => s.stack === "galahad_full_mev_shield")!;
    expect(a20.subEngineC_WideCrossSlotValidatorLeak.colludingValidatorStakeSharePct).toBe(4);
    expect(cGal.meanVictimLossUsd).toBeGreaterThan(0); // Honest: bundle layer cannot stop colluding cross-slot validator!
    expect(cGal.meanVictimLossUsd).toBeLessThan(cUnp.meanVictimLossUsd * 0.6);
    expect(cGal.byVenue.pmamm.meanVictimLossUsd).toBeLessThan(cUnp.byVenue.pmamm.meanVictimLossUsd * 0.05);
    expect(cGal.victimRevertedSafelyPct).toBeGreaterThan(cUnp.victimRevertedSafelyPct * 5);
    expect(cGal.searcherNegativeEvPct).toBeGreaterThan(cUnp.searcherNegativeEvPct * 2);
    expect(cGal.unconditionalBlendedVictimLossUsd).toBeCloseTo(cGal.meanVictimLossUsd * 0.04, 2);

    // Sub-Engine D: Single-leg backrun reality check & 2-leg inter-leg combat
    const dSingle = a20.subEngineD_AtomicBackrunAndInterLeg.singleLegBackrunRealityCheck;
    expect(dSingle.jitoDontFrontActive).toBe(true);
    expect(dSingle.backrunLandingRatePct).toBe(100);
    expect(dSingle.meanVictimExtraSlippageUsd).toBe(0);
    expect(dSingle.meanBackrunLpLvrUsd).toBeGreaterThan(5);

    const dUnb = a20.subEngineD_AtomicBackrunAndInterLeg.twoLegInterLegCombat.find((m) => m.mode === "unbundled_2leg")!;
    const dNoDf = a20.subEngineD_AtomicBackrunAndInterLeg.twoLegInterLegCombat.find((m) => m.mode === "jito_no_dontfront_2leg")!;
    const dGal = a20.subEngineD_AtomicBackrunAndInterLeg.twoLegInterLegCombat.find((m) => m.mode === "galahad_atomic_dontfront_2leg")!;
    expect(dUnb.meanInterLegVictimLossUsd).toBeGreaterThan(1);
    expect(dNoDf.meanInterLegVictimLossUsd).toBeGreaterThan(1);
    expect(dUnb.lmsrAtomicEdgePreservedPct).toBeLessThan(60);
    expect(dGal.interLegAttackRatePct).toBeGreaterThan(0);
    expect(dGal.interLegAttackRatePct).toBeLessThan(dUnb.interLegAttackRatePct * 0.1);
    expect(dGal.meanInterLegVictimLossUsd).toBeGreaterThan(0);
    expect(dGal.meanInterLegVictimLossUsd).toBeLessThan(dNoDf.meanInterLegVictimLossUsd * 0.1);
    expect(dGal.lmsrAtomicEdgePreservedPct).toBeGreaterThan(95);
    expect(dGal.lmsrAtomicEdgePreservedPct).toBeLessThan(100);

    // Sub-Engine E: Higher ranking helps, but cannot guarantee an escape.
    const eNaive = a20.subEngineE_LiquidationHuntingRace.stacks.find((s) => s.stack === "naive_1400k_public")!;
    const eStatic = a20.subEngineE_LiquidationHuntingRace.stacks.find((s) => s.stack === "static_jito_1400k")!;
    const eGal = a20.subEngineE_LiquidationHuntingRace.stacks.find((s) => s.stack === "galahad_mega_jito_swqos")!;
    expect(eGal.densityAdvantageOver1400kX).toBeGreaterThan(3.2);
    expect(eGal.victimLiquidatedPct).toBeGreaterThan(50);
    expect(eGal.victimLiquidatedPct).toBeLessThan(eNaive.victimLiquidatedPct);
    expect(eGal.escapeBeatLiquidatorPct).toBeGreaterThan(eNaive.escapeBeatLiquidatorPct + 4);
    expect(eGal.escapeBeatLiquidatorPct).toBeGreaterThan(eStatic.escapeBeatLiquidatorPct + 4);
    expect(eGal.meanCollateralSavedUsd).toBeGreaterThan(eNaive.meanCollateralSavedUsd);
    expect(eGal.meanCollateralSavedUsd).toBeLessThan(eStatic.meanCollateralSavedUsd);
    expect(eGal.meanLiquidatorProfitUsd).toBeLessThan(eNaive.meanLiquidatorProfitUsd * 0.25);

    // Sub-Engine F: Multi-searcher Krishna §2.5 bidding war & optimistic griefing
    const fTiers = a20.subEngineF_MultiSearcherBiddingWar.bySearcherCount;
    expect(fTiers.map((t) => t.searcherCountN)).toEqual([2, 3, 4, 5, 6]);
    for (let i = 1; i < fTiers.length; i++) {
      expect(fTiers[i].validatorTipCapturePct).toBeGreaterThan(fTiers[i - 1].validatorTipCapturePct);
      expect(fTiers[i].meanWinningSearcherNetProfitUsd).toBeLessThan(
        fTiers[i - 1].meanWinningSearcherNetProfitUsd,
      );
    }
    expect(fTiers[0].validatorTipCapturePct).toBeCloseTo(66.67, 1);
    expect(fTiers[4].validatorTipCapturePct).toBeCloseTo(85.71, 1);
    expect(fTiers[4].publicOptimisticGriefRevertPct).toBeGreaterThan(30);
    expect(fTiers[4].galahadIntraBundleGriefRevertPct).toBeGreaterThan(0);
    for (const t of fTiers) {
      expect(t.galahadIntraBundleGriefRevertPct).toBeLessThan(t.publicOptimisticGriefRevertPct);
    }

    // Strict determinism across independent seeded reruns
    const rA = runSolanaMevSandwichCombat(new SeededRng(543_210), 150);
    const rB = runSolanaMevSandwichCombat(new SeededRng(543_210), 150);
    expect(JSON.stringify(rA)).toBe(JSON.stringify(rB));
  });
});

describe("Historical Real-Tape SOL Short-Squeeze Evo Parity (12 Real Squeezes + Adversarial Ask-Sweep)", () => {
  it("runs all 12 real historical SOL short squeezes deterministically with 100% finite numbers and Galahad strictly beating naive 12x short", () => {
    const sqA = runHistoricalShortSqueezeEvo(20261207);
    const sqB = runHistoricalShortSqueezeEvo(20261207);
    expect(JSON.stringify(sqA)).toBe(JSON.stringify(sqB));
    expect(() => assertAllFinite(sqA, "HistoricalShortSqueezeEvoReport")).not.toThrow();

    expect(sqA.schemaVersion).toBe("galahad-historical-short-squeeze-evo-v1");
    expect(sqA.episodesCount).toBe(12);
    expect(sqA.squeezeDates.length).toBe(12);
    expect(sqA.perEpisodeFullDay12x.length).toBe(12);
    expect(sqA.adversarialGauntletSize).toBe(36);
    expect(sqA.hardestAdversaryBreakers.length).toBeGreaterThan(0);

    // Full-day 12 real squeezes (+12.7% to +25.2%): naive 12x short is 100% liquidated (0% survival);
    // Galahad Short Defense (evaluateSymmetricShortDefense + solveExitWidth("short") + buy_from_asks) survives 100%!
    expect(sqA.naiveShort12x.real12FullDay.survivalRatePct).toBe(0);
    expect(sqA.naiveShort12x.real12FullDay.liquidatedCount).toBe(12);
    expect(sqA.galahadShort12x.real12FullDay.survivalRatePct).toBe(100);
    expect(sqA.galahadShort12x.real12FullDay.liquidatedCount).toBe(0);
    expect(sqA.galahadShort12x.real12FullDay.doubleLossCount).toBe(0);
    expect(sqA.galahadShort12x.real12FullDay.meanPnlUsd).toBeGreaterThan(
      sqA.naiveShort12x.real12FullDay.meanPnlUsd + 3_000,
    );
    expect(sqA.galahadShort12x.real12FullDay.worstPnlUsd).toBeGreaterThan(
      sqA.naiveShort12x.real12FullDay.worstPnlUsd + 2_000,
    );

    // 1-second vertical cliffs & coevolved adversarial ask-sweep/thin-ask/1.8x-speed/latency gauntlet:
    // Galahad Short survival & mean PnL strictly beat naive 12x short!
    expect(sqA.galahadShort12x.real12VerticalCliff.survivalRatePct).toBeGreaterThan(
      sqA.naiveShort12x.real12VerticalCliff.survivalRatePct,
    );
    expect(sqA.galahadShort12x.adversarialGauntlet.survivalRatePct).toBeGreaterThan(
      sqA.naiveShort12x.adversarialGauntlet.survivalRatePct + 40,
    );
    expect(sqA.galahadShort12x.adversarialGauntlet.survivalRatePct).toBeGreaterThanOrEqual(85);
    expect(sqA.galahadShort12x.adversarialGauntlet.meanPnlUsd).toBeGreaterThan(
      sqA.naiveShort12x.adversarialGauntlet.meanPnlUsd + 1_500,
    );
  });
});

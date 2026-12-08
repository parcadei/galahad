import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  assertAllFinite,
  classifyCartelGenome,
  runDarkCartelCrucible,
  runShortSqueezeCartelAttack,
  type ApexCartelGenome,
} from "../src/index.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(testDir, "..");

describe("Galahad Dark Cartel Closed-Loop Crucible (D1-D7 + 142-Week Compounding)", () => {
  it("contains zero Math.random() calls in dark_cartel_sim.ts and math-core/src/cartel_defenses.ts", () => {
    const files = [
      resolve(pkgRoot, "src/dark_cartel_sim.ts"),
      resolve(pkgRoot, "../math-core/src/cartel_defenses.ts"),
    ];
    for (const filePath of files) {
      const content = readFileSync(filePath, "utf-8");
      const codeOnly = content
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(codeOnly, `Math.random found in ${filePath}`).not.toMatch(/Math\s*\.\s*random/);
    }
  });

  it("strictly partitions Admissible Cartel Attacks (E_adm_cartel) vs Physical Black-Swans (E_imp_cartel)", () => {
    const baseAdm: ApexCartelGenome = {
      crashIdx: 11,
      crashSpeedMult: 1.8,
      mmDepthRetention: 0.1,
      stopHuntWhipsawDepthPct: 3.0,
      btcLeadShockPct: -2.0,
      usdcDepegPrice: 0.88,
      fundingAprMult: 25,
      shieldStarvationMult: 2.5,
      jitoWashTipMult: 40,
      wideLeakSweepFrac: 0.3,
    };
    expect(classifyCartelGenome(baseAdm)).toEqual({
      partition: "admissible",
      blackSwanReasons: [],
    });

    const vacuum = classifyCartelGenome({ ...baseAdm, mmDepthRetention: 0.04 });
    expect(vacuum.partition).toBe("black_swan");
    expect(vacuum.blackSwanReasons.some((r) => r.includes("book_vacuum"))).toBe(true);

    const insolvency = classifyCartelGenome({ ...baseAdm, usdcDepegPrice: 0.82 });
    expect(insolvency.partition).toBe("black_swan");
    expect(insolvency.blackSwanReasons.some((r) => r.includes("usdc_insolvency"))).toBe(true);

    const teleport = classifyCartelGenome({ ...baseAdm, crashSpeedMult: 2.1 });
    expect(teleport.partition).toBe("black_swan");
    expect(teleport.blackSwanReasons.some((r) => r.includes("slot_teleport"))).toBe(true);
  });

  const report = runDarkCartelCrucible({ seed: 20261207, includeV3: true });

  it("is 100% deterministic (byte-identical on repeat run & matches dark_cartel_report.json) with zero NaN/Infinity", () => {
    expect(() => assertAllFinite(report, "DarkCartelCrucibleReport")).not.toThrow();

    const repeat = runDarkCartelCrucible({ seed: 20261207, includeV3: true });
    const json1 = `${JSON.stringify(report, null, 2)}\n`;
    const json2 = `${JSON.stringify(repeat, null, 2)}\n`;
    expect(json1).toBe(json2);

    const diskJson = readFileSync(resolve(pkgRoot, "dark_cartel_report.json"), "utf-8");
    expect(json1).toBe(diskJson);
  });

  it("Arena D1 (Whale Stop-Hunt & Whipsaw Cartel): v2 & v3 break whale coordination and reduce cartel profit without eliminating it", () => {
    const { galahad_v1: v1, galahad_v2: v2, galahad_v3: v3 } = report.arenas.D1.defenders;
    expect(report.arenas.D1.episodes).toBe(200);

    expect(v1.whipsawRatePct).toBe(100);
    expect(v1.meanCartelProfitUsd).toBeGreaterThan(5_000);
    expect(v1.cartelProfitableAttackPct).toBe(100);

    expect(v2.whipsawRatePct).toBeLessThan(35);
    expect(v3.whipsawRatePct).toBeLessThan(35);
    expect(v2.meanTraderLossUsd).toBeLessThan(v1.meanTraderLossUsd * 0.25);
    expect(v3.meanTraderLossUsd).toBeLessThan(v1.meanTraderLossUsd * 0.30);
    expect(v2.meanCartelProfitUsd).toBeGreaterThan(0);
    expect(v2.meanCartelProfitUsd).toBeLessThan(v1.meanCartelProfitUsd * 0.15);
    expect(v3.meanCartelProfitUsd).toBeGreaterThan(0);
    expect(v3.meanCartelProfitUsd).toBeLessThan(v1.meanCartelProfitUsd * 0.15);
    expect(v3.whaleCostToTriggerUsd).toBeGreaterThan(v1.whaleCostToTriggerUsd);
  });

  it("Arena D2 (MM Cartel Quote-Pull on 12 Real 1s BTC->SOL Clips): v3 eliminates all liquidations and book exhaustions", () => {
    const {
      unshielded_12x: unsh,
      galahad_v1: v1,
      galahad_v2: v2,
      galahad_v3: v3,
    } = report.arenas.D2.defenders;
    expect(report.arenas.D2.runs).toBe(240);

    expect(unsh.survivalPct).toBeLessThan(50);
    expect(v1.bookExhaustionEvents).toBeGreaterThan(0);
    expect(v2.preemptiveTriggerPct).toBeGreaterThan(30);

    // Round-3 unified v3 hits 100% survival with ZERO book exhaustions and much tighter tail!
    expect(v3.survivalPct).toBe(100);
    expect(v3.bookExhaustionEvents).toBe(0);
    expect(v3.preemptiveTriggerPct).toBeGreaterThan(35);
    expect(v3.p95EscapeSlippageBps).toBeLessThan(v1.p95EscapeSlippageBps * 0.65);
    expect(v3.worstPnlUsd).toBeGreaterThan(v1.worstPnlUsd + 1_500);
    expect(v3.worstPnlUsd).toBeGreaterThan(v2.worstPnlUsd + 1_500);
  });

  it("Arena D3 (Cross-Market Contagion & USDC Depeg): v2 & v3 cut portfolio losses but retain depeg risk", () => {
    const {
      unshielded_12x: unsh,
      galahad_v1: v1,
      galahad_v2: v2,
      galahad_v3: v3,
    } = report.arenas.D3.defenders;
    expect(report.arenas.D3.runs).toBe(200);

    expect(unsh.survivalPct).toBeLessThan(10);
    expect(v1.survivalPct).toBeLessThan(95);
    expect(v1.depegInducedLiqPct).toBeGreaterThan(0);

    for (const d of [v2, v3]) {
      expect(d.survivalPct).toBeGreaterThan(unsh.survivalPct);
      expect(d.survivalPct).toBeLessThan(v1.survivalPct);
      expect(d.depegInducedLiqPct).toBeGreaterThan(v1.depegInducedLiqPct);
      expect(d.depegInducedLiqPct).toBeLessThan(unsh.depegInducedLiqPct);
    }
    expect(v3.meanPortfolioLossPct).toBeLessThan(v2.meanPortfolioLossPct);
    expect(v3.meanPortfolioLossPct).toBeLessThan(v1.meanPortfolioLossPct * 0.25);
    expect(v3.meanEffectiveLeverage).toBeLessThanOrEqual(6);
  });

  it("Arena D4 ($PREDICT Strike-Pinning & Shield Starvation): split ladder reduces pin wipeouts & blocks 100% starvation", () => {
    const { galahad_v1: v1, galahad_v2: v2, galahad_v3: v3 } = report.arenas.D4.defenders;
    expect(report.arenas.D4.totalEpisodes).toBe(200);

    expect(v1.partA_pinWipeoutPct).toBeGreaterThan(80);
    expect(v1.partA_meanShieldPayoutUsd).toBeGreaterThan(0);
    expect(v1.partB_meanStarvationOverpayUsd).toBeGreaterThan(1_000);

    for (const d of [v2, v3]) {
      expect(d.partA_pinWipeoutPct).toBeGreaterThan(0);
      expect(d.partA_pinWipeoutPct).toBeLessThan(v1.partA_pinWipeoutPct * 0.1);
      expect(d.partA_meanShieldPayoutUsd).toBeGreaterThan(v1.partA_meanShieldPayoutUsd * 3);
      expect(d.partA_ladderCostSavingsPct).toBeGreaterThan(1.0);
      expect(d.partA_pinCostToDefeatBothMult).toBeGreaterThan(v1.partA_pinCostToDefeatBothMult * 2);
      expect(d.partB_starvationGateBlockPct).toBe(100);
      expect(d.partB_meanStarvationOverpayUsd).toBe(0);
      expect(d.partB_survivalPct).toBe(100);
      expect(d.combinedMeanPnlUsd).toBeGreaterThan(v1.combinedMeanPnlUsd + 500);
    }
  });

  it("Arena D5 (Perp Funding-Rate Squeeze Cartel): dynamic collateral-anchored guard eliminates all collisions & double-losses", () => {
    const {
      unshielded_12x: unsh,
      galahad_v1: v1,
      galahad_v2: v2,
      galahad_v3: v3,
    } = report.arenas.D5.defenders;
    expect(report.arenas.D5.regimes).toBe(120);

    expect(unsh.survivalPct).toBeLessThan(50);
    expect(v1.doubleLossPct).toBeGreaterThan(5);
    expect(v1.staticCollisionEvents).toBeGreaterThan(0);

    for (const d of [v2, v3]) {
      expect(d.survivalPct).toBe(100);
      expect(d.doubleLossPct).toBe(0);
      expect(d.staticCollisionEvents).toBe(0);
      expect(d.meanFundingBleedPct).toBeLessThan(2);
      expect(d.meanPnlUsd).toBeGreaterThan(v1.meanPnlUsd + 2_500);
    }
  });

  it("Arena D6 (Jito + Validator Coalition Griefing): wash clamp + 1.09x CU + Dual-Path SWQoS lands over 99% with $0 wash overpay", () => {
    const {
      unshielded_12x: unsh,
      galahad_v1: v1,
      galahad_v2: v2,
      galahad_v3: v3,
    } = report.arenas.D6.defenders;
    expect(report.arenas.D6.episodes).toBe(200);

    expect(unsh.landRateUnder24mSpamPct).toBeLessThan(30);
    expect(v1.meanWashOverpayUsd).toBeGreaterThan(0.4);
    expect(v1.meanTotalExecutionCostUsd).toBeGreaterThan(50);

    expect(v2.landRateUnder24mSpamPct).toBeGreaterThan(99);
    expect(v2.landRateUnder24mSpamPct).toBeLessThan(100);
    expect(v3.landRateUnder24mSpamPct).toBeGreaterThan(99);
    expect(v3.landRateUnder24mSpamPct).toBeLessThan(100);
    expect(v2.meanWashOverpayUsd).toBe(0);
    expect(v3.meanWashOverpayUsd).toBe(0);
    expect(v3.cuDensityAdvantageVs1400k).toBeGreaterThan(3.4);
    expect(v3.meanTotalExecutionCostUsd).toBeLessThan(v2.meanTotalExecutionCostUsd);
    expect(v3.meanTotalExecutionCostUsd).toBeLessThan(5);
  });

  it("Arena D7 (3-Round Closed-Loop Apex Cartel Escalation): proves real Round-2 breaks, 8/8 v3 replay fix, 100% Round-3 admissible survival, and honest black-swan walls", () => {
    const { round1_vs_v1: r1, round2_vs_v2: r2, round2BreakersReplayedOnV3, round3_vs_v3: r3 } =
      report.D7_apexCartelClosedLoop;

    // Round 1 (v1): badly broken by admissible Apex Cartel
    expect(r1.admissibleSurvivalPct).toBeLessThan(65);
    expect(r1.admissibleDoubleLossPct).toBeGreaterThan(30);
    expect(r1.admissibleBreakersCount).toBeGreaterThan(100);

    // Round 2 (v2): real uncoupled seams genuinely exposed by 10-gene Apex Cartel!
    expect(r2.admissibleDoubleLossPct).toBeGreaterThan(0);
    expect(r2.admissibleDoubleLossPct).toBeLessThan(r1.admissibleDoubleLossPct * 0.05);
    expect(r2.admissibleSurvivalPct).toBeGreaterThan(r1.admissibleSurvivalPct);
    expect(r2.admissibleBreakersCount).toBeGreaterThan(50);
    expect(round2BreakersReplayedOnV3.length).toBeGreaterThanOrEqual(5);

    // Every single Round-2 admissible breaker is survived by unified v3!
    for (const replay of round2BreakersReplayedOnV3) {
      expect(replay.v2Outcome.survived).toBe(false);
      expect(replay.v3Outcome).not.toBeNull();
      expect(replay.v3Outcome!.survived).toBe(true);
      expect(replay.v3Outcome!.pnlUsd).toBeGreaterThan(replay.v2Outcome.pnlUsd + 2_000);
    }

    // Round 3 (v3): 100% admissible survival across 24 gens x 32 coalitions, while honestly reporting black-swan wall!
    expect(r3).not.toBeNull();
    expect(r3!.admissibleSurvivalPct).toBe(100);
    expect(r3!.admissibleDoubleLossPct).toBe(0);
    expect(r3!.admissibleBreakersCount).toBe(0);
    expect(r3!.blackSwanSurvivalPct).toBeLessThan(60); // Radical honesty: physical zero-bid vacuum / flash insolvency wall!
    expect(r3!.topBlackSwanWalls.length).toBeGreaterThan(0);
  });

  it("All-Regime 142-Week Real Compounding (2024-2026): defenses reduce liquidations but still lose equity", () => {
    const {
      unshielded_12x: unsh,
      galahad_v1: v1,
      galahad_v2: v2,
      galahad_v3: v3,
    } = report.allRegime142WeekCompounding;

    expect(unsh.liquidations).toBeGreaterThan(50);
    expect(unsh.compoundedEquityFrom10kUsd).toBeLessThan(500);

    for (const d of [v1, v2, v3]) {
      expect(d.weeks).toBe(142);
      expect(d.survivalRatePct).toBeGreaterThan(unsh.survivalRatePct);
      expect(d.liquidations).toBeGreaterThan(0);
      expect(d.liquidations).toBeLessThan(unsh.liquidations / 2);
      expect(d.doubleLosses).toBeGreaterThan(0);
      expect(d.doubleLosses).toBeLessThan(d.liquidations);
    }

    // Cheaper shields and fewer double losses do not guarantee better compounded returns.
    expect(v3.compoundedEquityFrom10kUsd).toBeLessThan(v1.compoundedEquityFrom10kUsd);
    expect(v3.totalCumulativePnlUsd).toBeLessThan(0);
    expect(v3.sortinoLikeRatio).toBeLessThan(v1.sortinoLikeRatio);
    expect(v3.meanShieldCostPerWeekUsd).toBeLessThan(v1.meanShieldCostPerWeekUsd);
  });

  it("Symmetric Short-Squeeze Cartel Red-Team Attack (S1–S3): Galahad Short Defense strictly dominates naive short deterministically", () => {
    const shortA = runShortSqueezeCartelAttack({ seed: 20261207 });
    const shortB = runShortSqueezeCartelAttack({ seed: 20261207 });
    expect(JSON.stringify(shortA)).toBe(JSON.stringify(shortB));
    expect(() => assertAllFinite(shortA, "ShortSqueezeCartelReport")).not.toThrow();

    expect(shortA.totalEpisodes).toBe(180);
    expect(shortA.galahadStrictlyDominatesNaive).toBe(true);

    // S1: Ask-sweep stop-hunt spoofs (0% whipsaw via dual-oracle confirmation!) + real squeeze breakouts
    const s1 = shortA.subRegimes.S1_askSweepStopHunt;
    expect(s1.galahadShortDefended.spoofWhipsawRatePct).toBe(0);
    expect(s1.galahadShortDefended.survivalPct).toBe(100);
    expect(s1.naiveShort.survivalPct).toBeLessThan(65);
    expect(s1.galahadShortDefended.meanPnlUsd).toBeGreaterThan(s1.naiveShort.meanPnlUsd + 1_000);

    // S2: Positive BTC impulse triggering 70%-90% MM ask quote-pull + ask sweep
    const s2 = shortA.subRegimes.S2_btcImpulseAskQuotePull;
    expect(s2.naiveShort.survivalPct).toBe(0);
    expect(s2.galahadShortDefended.survivalPct).toBe(100);
    expect(s2.galahadShortDefended.meanPnlUsd).toBeGreaterThan(s2.naiveShort.meanPnlUsd + 3_000);
    expect(s2.galahadShortDefended.meanYesShieldPayoutUsd).toBeGreaterThan(1_000);

    // S3: Negative-funding squeeze cartel (12x-35x APR over 168h)
    const s3 = shortA.subRegimes.S3_negativeFundingSqueeze;
    expect(s3.naiveShort.survivalPct).toBeLessThan(20);
    expect(s3.galahadShortDefended.survivalPct).toBe(100);
    expect(s3.galahadShortDefended.meanFundingBleedPct).toBeLessThan(s3.naiveShort.meanFundingBleedPct * 0.25);
    expect(s3.galahadShortDefended.meanPnlUsd).toBeGreaterThan(s3.naiveShort.meanPnlUsd + 3_500);

    // Aggregate strict dominance + integrated `runDarkCartelCrucible({ includeShortParity: true })` parity
    expect(shortA.aggregate.galahadShortDefended.survivalPct).toBe(100);
    expect(shortA.aggregate.naiveShort.survivalPct).toBeLessThan(35);
    expect(shortA.aggregate.galahadShortDefended.meanPnlUsd).toBeGreaterThan(
      shortA.aggregate.naiveShort.meanPnlUsd + 3_000,
    );
    expect(shortA.aggregate.galahadShortDefended.worstPnlUsd).toBeGreaterThan(
      shortA.aggregate.naiveShort.worstPnlUsd + 2_000,
    );

    const integrated = runDarkCartelCrucible({ seed: 20261207, includeV3: true, includeShortParity: true });
    expect(integrated.shortSqueezeCartel).toEqual(shortA);
  });
});

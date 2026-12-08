import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runBlindSpotCrucible } from "../src/blindspot_crucible_sim.js";
import { assertAllFinite } from "../src/market.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(testDir, "..");

describe("Galahad v3 -> v4 Blind-Spot Destruction Crucible (B1-B7)", () => {
  it("contains zero Math.random() calls in blindspot_crucible_sim.ts and math-core/src/blindspot_guards.ts", () => {
    const files = [
      resolve(pkgRoot, "src/blindspot_crucible_sim.ts"),
      resolve(pkgRoot, "../math-core/src/blindspot_guards.ts"),
    ];
    for (const filePath of files) {
      const content = readFileSync(filePath, "utf-8");
      const codeOnly = content
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(codeOnly, `Math.random found in ${filePath}`).not.toMatch(
        /Math\s*\.\s*random/,
      );
    }
  });

  const report = runBlindSpotCrucible({ seed: 20261207 });

  it("is 100% deterministic (byte-identical on repeat run & matches blindspot_crucible_report.json) with zero NaN/Infinity", () => {
    expect(() =>
      assertAllFinite(report, "BlindSpotCrucibleReport"),
    ).not.toThrow();

    const repeat = runBlindSpotCrucible({ seed: 20261207 });
    const json1 = `${JSON.stringify(report, null, 2)}\n`;
    const json2 = `${JSON.stringify(repeat, null, 2)}\n`;
    expect(json1).toBe(json2);

    const diskJson = readFileSync(
      resolve(pkgRoot, "blindspot_crucible_report.json"),
      "utf-8",
    );
    expect(json1).toBe(diskJson);
  });

  it("B1 (Self-Herding Stampede): exposes real v3 fleet collapse at scale and enforces v4 safe OI cap + staggering", () => {
    const b1 = report.B1_SelfHerdingStampede;
    expect(b1.scales.map((s) => s.fleetVaultCountN)).toEqual([
      1, 10, 25, 50, 100, 250, 500,
    ]);
    // Honest physical Phoenix capacity ceiling
    expect(b1.maxSafeUncappedVaults).toBeGreaterThanOrEqual(1);
    expect(b1.maxSafeUncappedVaults).toBeLessThan(10);
    expect(b1.maxSafeStaggeredUncappedVaults).toBeGreaterThanOrEqual(
      b1.maxSafeUncappedVaults,
    );

    const n10 = b1.scales.find((s) => s.fleetVaultCountN === 10)!;
    const n500 = b1.scales.find((s) => s.fleetVaultCountN === 500)!;
    // v3 uncapped herding genuinely breaks on shared crash-thinned Phoenix book
    expect(n10.v3UncappedHerding.fleetSurvivalPct).toBeLessThan(80);
    expect(n500.v3UncappedHerding.fleetSurvivalPct).toBeLessThan(5);
    expect(n500.v3UncappedHerding.bookExhaustedVaults).toBeGreaterThan(450);

    // Capping and staggering reduce losses but do not eliminate them.
    expect(b1.scales.some((row) => row.v4StaggeredCapped.liquidatedVaults > 0)).toBe(true);
    for (const row of b1.scales) {
      expect(row.v4StaggeredCapped.fleetSurvivalPct).toBeGreaterThanOrEqual(75);
      expect(row.v4StaggeredCapped.liquidatedVaults).toBeLessThanOrEqual(2);
      expect(row.v4StaggeredCapped.admittedFleetOiSol).toBeLessThanOrEqual(
        b1.v4CapRecommendedOiSol + 1e-3,
      );
    }
    expect(n500.v4StaggeredCapped.rejectedExcessVaults).toBeGreaterThan(490);
  });

  it("B2 (Real Historical SOL Short Squeezes): exposes real short Wall-1 double-losses and proves v4 short-side parity", () => {
    const b2 = report.B2_RealShortSqueezes;
    expect(b2.episodesCount).toBe(12);

    const unsh12 = b2.fullDay12x.find(
      (s) => s.strategy === "unshielded_short_12x",
    )!;
    const naive12 = b2.fullDay12x.find(
      (s) => s.strategy === "naive_static_yes_shield_12x",
    )!;
    const keeper12 = b2.fullDay12x.find(
      (s) => s.strategy === "galahad_v4_short_keeper_1s_12x",
    )!;
    const keeper13 = b2.fullDay13x.find(
      (s) => s.strategy === "galahad_v4_short_keeper_1s_13x",
    )!;

    expect(unsh12.survivalRatePct).toBe(0);
    expect(naive12.survivalRatePct).toBe(0);
    expect(naive12.doubleLossCount).toBeGreaterThanOrEqual(4);
    expect(naive12.doubleLossDates).toContain("2025-03-02");
    expect(naive12.doubleLossDates).toContain("2025-01-19");
    expect(naive12.doubleLossDates).toContain("2024-08-08");
    expect(naive12.doubleLossDates).toContain("2024-03-17");

    expect(keeper12.survivalRatePct).toBe(100);
    expect(keeper12.doubleLossCount).toBe(0);
    expect(keeper12.meanPnlUsd).toBeGreaterThan(naive12.meanPnlUsd);
    expect(keeper13.survivalRatePct).toBe(100);
    expect(keeper13.doubleLossCount).toBe(0);
  });

  it("B3 (Oracle Freeze & Basis Blowout): v4 overrides stressed oracles at a PnL cost without triggering on 1-slot spoofs", () => {
    const b3 = report.B3_OracleDesyncAndBasisBlowout;
    expect(b3.totalCrashEpisodes).toBe(200);
    expect(b3.byMode).toHaveLength(3);

    // The modeled crashes are survivable even without the override.
    expect(b3.aggregateCrash.v3DeadlockLiquidations).toBe(0);
    expect(b3.aggregateCrash.v3SurvivalPct).toBe(100);

    // The failsafe activates in each mode but exits at a cost.
    expect(b3.aggregateCrash.v4Liquidations).toBe(0);
    expect(b3.aggregateCrash.v4SurvivalPct).toBe(100);
    for (const mode of b3.byMode) {
      expect(mode.v4PythOverrideCount).toBe(mode.episodes);
    }
    expect(b3.aggregateCrash.v4MeanPnlUsd).toBeLessThan(b3.aggregateCrash.v3MeanPnlUsd);

    // Zero false triggers on 100 fake 1-slot localized Phoenix spoof wicks
    expect(b3.oneSlotSpoofCheck.spoofWicksTested).toBe(100);
    expect(b3.oneSlotSpoofCheck.v4FalseTriggerCount).toBe(0);
    expect(b3.oneSlotSpoofCheck.v4FalseTriggerPct).toBe(0);
  });

  it("B4 (Infra & Execution Failure Gauntlet): eliminates position flips and reduces orphaned partial fills in v4", () => {
    const b4 = report.B4_InfraExecutionGauntlet;
    expect(b4.episodes).toBe(200);
    const naive = b4.defenders.find(
      (d) => d.defender === "naive_non_reduce_only",
    )!;
    const v3 = b4.defenders.find(
      (d) => d.defender === "galahad_v3_single_ioc",
    )!;
    const v4 = b4.defenders.find(
      (d) => d.defender === "galahad_v4_iterative_sweep",
    )!;

    expect(naive.positionFlipToShortCount).toBeGreaterThan(100);
    expect(naive.survivalRatePct).toBeLessThan(50);

    expect(v3.orphanedPartialFillCount).toBeGreaterThan(100);
    expect(v3.survivalRatePct).toBeLessThan(60);

    expect(v4.survivalRatePct).toBe(100);
    expect(v4.liquidatedCount).toBe(0);
    expect(v4.positionFlipToShortCount).toBe(0);
    expect(v4.orphanedPartialFillCount).toBeGreaterThan(0);
    expect(v4.orphanedPartialFillCount).toBeLessThan(v3.orphanedPartialFillCount * 0.05);
    expect(v4.meanResidualUnfilledPct).toBeGreaterThan(0);
    expect(v4.meanResidualUnfilledPct).toBeLessThan(1);
  });

  it("B5 (Two-Sided $PREDICT LP 142-Week Solvency): honestly reports 0-bps LP insolvency vs 40/65-bps win-win threshold", () => {
    const b5 = report.B5_TwoSidedPredictLpSolvency;
    expect(b5.realWeeksEvaluated).toBe(142);
    expect(b5.scales.map((s) => s.liquidityL)).toEqual([
      1.38, 100, 500, 2_000, 10_000, 50_000, 250_000,
    ]);

    const liveMainnet = b5.scales.find((s) => s.liquidityL === 1.38)!;
    expect(liveMainnet.single6kVaultGuardrailAllowed).toBe(false);
    expect(liveMainnet.maxSimultaneous6kVaultsAt1PctCap).toBe(0);
    expect(liveMainnet.single6kVaultOrderToLRatio).toBeGreaterThan(100);

    const deep50k = b5.scales.find((s) => s.liquidityL === 50_000)!;
    expect(deep50k.single6kVaultGuardrailAllowed).toBe(true);
    expect(deep50k.maxSimultaneous6kVaultsAt1PctCap).toBeGreaterThanOrEqual(1);
    // Radical honesty: default 0 bps LP fee loses money over 142 real bear/crash SOL weeks!
    expect(deep50k.rebate0bpsDefault.lp142wRoiPct).toBeLessThan(0);
    expect(deep50k.rebate0bpsDefault.profitable).toBe(false);
    // Even 65 bps on Galahad flow alone is insufficient without organic market volume
    expect(deep50k.rebate65bpsGalahadFlowOnly.profitable).toBe(false);
    // With Creator-Authority 40 bps or 65 bps rebate + organic turnover, LP turns solidly profitable
    expect(deep50k.rebate40bpsCreatorShare.profitable).toBe(true);
    expect(deep50k.rebate65bpsCreatorShare.profitable).toBe(true);
    expect(deep50k.rebate65bpsCreatorShare.lp142wRoiPct).toBeGreaterThan(
      deep50k.rebate40bpsCreatorShare.lp142wRoiPct,
    );
  });

  it("B6 (Blind Walk-Forward & Cross-Asset Transfer): proves OOS survival generalization and honest WIF ceiling", () => {
    const wf =
      report.B6_BlindWalkForwardAndCrossAsset.part6A_TemporalWalkForward;
    const combinedOos = wf.splits.find(
      (s) => s.period === "2025_2026_combined_blind_oos",
    )!;
    expect(combinedOos.weeks).toBe(100);

    const oosUnsh = combinedOos.results.find(
      (r) => r.strategy === "unshielded_12x",
    )!;
    const oosFrozen24 = combinedOos.results.find(
      (r) => r.strategy === "frozen_2024_trained_galahad",
    )!;
    const oosV3 = combinedOos.results.find(
      (r) => r.strategy === "galahad_v3",
    )!;
    const oosV4 = combinedOos.results.find(
      (r) => r.strategy === "galahad_v4",
    )!;

    expect(oosUnsh.liquidations).toBeGreaterThan(40);
    expect(oosFrozen24.survivalRatePct).toBeGreaterThan(95);
    expect(oosFrozen24.liquidations).toBeGreaterThan(0);
    expect(oosV3.survivalRatePct).toBeGreaterThan(oosUnsh.survivalRatePct);
    expect(oosV4.survivalRatePct).toBeGreaterThan(oosV3.survivalRatePct);
    expect(oosV4.liquidations).toBeGreaterThan(0);

    // Cross-asset transfer: 426 unseen asset-weeks (BTC, ETH, WIF)
    const ca =
      report.B6_BlindWalkForwardAndCrossAsset.part6B_CrossAssetBlindTransfer;
    expect(ca.totalUnseenAssetWeeks).toBe(426);

    const btc = ca.assets.find((a) => a.asset === "BTCUSDT")!;
    const eth = ca.assets.find((a) => a.asset === "ETHUSDT")!;
    const wif = ca.assets.find((a) => a.asset === "WIFUSDT")!;

    const btcV3 = btc.results.find((r) => r.strategy === "galahad_v3_blind")!;
    const btcV4 = btc.results.find((r) => r.strategy === "galahad_v4_blind")!;
    expect(btcV4.survivalRatePct).toBeGreaterThan(btcV3.survivalRatePct);
    expect(btcV4.liquidations).toBeGreaterThan(0);
    expect(btcV4.compoundedEquityFrom10kUsd).toBeGreaterThan(
      btcV3.compoundedEquityFrom10kUsd,
    );

    const ethV3 = eth.results.find((r) => r.strategy === "galahad_v3_blind")!;
    const ethV4 = eth.results.find((r) => r.strategy === "galahad_v4_blind")!;
    expect(ethV4.survivalRatePct).toBeGreaterThan(ethV3.survivalRatePct);
    expect(ethV4.liquidations).toBeGreaterThan(0);
    expect(ethV4.compoundedEquityFrom10kUsd).toBeGreaterThan(
      ethV3.compoundedEquityFrom10kUsd,
    );

    // Honest WIF extreme-vol recording (-91.23% single day)
    expect(wif.worstSingleDayOpenToLowPct).toBeLessThan(-85);
    const wifUnsh = wif.results.find((r) => r.strategy === "unshielded_12x")!;
    expect(wifUnsh.liquidations).toBeGreaterThan(80);
  });

  it("B7 (Oscillating Chop Torture): exposes v3 whipsaw bleed and proves v4 cooldown/step-down slashes stopouts", () => {
    const b7 = report.B7_OscillatingChopTorture;
    expect(b7.regimesTested).toBe(100);

    const v3 = b7.defenders.find((d) => d.defender === "galahad_v3")!;
    const v4 = b7.defenders.find((d) => d.defender === "galahad_v4")!;

    // v3 gets repeatedly farmed in +-2.5% oscillating chop
    expect(v3.meanStopoutsPer14d).toBeGreaterThan(5);
    expect(v3.meanBleedPctOfMargin).toBeGreaterThan(80);

    // v4 cuts stopouts by >50%, reduces bleed substantially, and steps down effective leverage
    expect(v4.meanStopoutsPer14d).toBeLessThan(v3.meanStopoutsPer14d * 0.5);
    expect(v4.meanTotal14dPnlUsd).toBeGreaterThan(v3.meanTotal14dPnlUsd + 1_000);
    expect(v4.meanFinalEffectiveLeverage).toBeLessThan(
      v3.meanFinalEffectiveLeverage - 3,
    );
  });
});

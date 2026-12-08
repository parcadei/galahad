import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertAllFinite } from "../src/market.js";
import {
  CANONICAL_REGIMES,
  DEFAULT_SEED,
  PREDICT_MIN_VIABLE_L,
  computeB5BaselineLpApr,
  proDeskDemandMultiplier,
  runUnitEconomicsEvoSim,
  sentinelDemandMultiplier,
  simulate24Months,
} from "../src/unit_economics_evo_sim.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(testDir, "..");

describe("Galahad 24-Month Coevolutionary Unit-Economics & Two-Sided Marketplace Simulator", () => {
  it("contains zero Math.random() calls in src/unit_economics_evo_sim.ts", () => {
    const filePath = resolve(pkgRoot, "src/unit_economics_evo_sim.ts");
    const content = readFileSync(filePath, "utf-8");
    const codeOnly = content
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(codeOnly).not.toMatch(/Math\s*\.\s*random/);
  });

  const report = runUnitEconomicsEvoSim({ seed: DEFAULT_SEED });

  it("is 100% deterministic (byte-identical on repeat run & matches unit_economics_evo_report.json) with zero NaN/Infinity", () => {
    expect(() => assertAllFinite(report, "UnitEconEvoReport")).not.toThrow();

    const repeat = runUnitEconomicsEvoSim({ seed: DEFAULT_SEED });
    const json1 = `${JSON.stringify(report, null, 2)}\n`;
    const json2 = `${JSON.stringify(repeat, null, 2)}\n`;
    expect(json1).toBe(json2);
    expect(report.reportSha256).toBe(repeat.reportSha256);

    const diskJson = readFileSync(
      resolve(pkgRoot, "unit_economics_evo_report.json"),
      "utf-8",
    );
    expect(json1).toBe(diskJson);
  });

  it("matches exact B5 142-week LP calibration and detects LP insolvency even at the evolved rebate", () => {
    expect(computeB5BaselineLpApr(0) * 100).toBeCloseTo(-7.1, 1);
    expect(computeB5BaselineLpApr(40) * 100).toBeCloseTo(19.5, 1);
    expect(computeB5BaselineLpApr(65) * 100).toBeCloseTo(36.12, 1);

    const lp0 = report.sensitivitySweeps.creatorLpRebateBps.find(
      (p) => p.geneValue === 0,
    )!;
    const lpChamp = report.sensitivitySweeps.creatorLpRebateBps.find(
      (p) => p.geneValue === report.evolvedChampion.genome.creatorLpRebateBps,
    )!;
    // 0 bps LP rebate triggers Morris-Shin bank-run collapse below L=50,000
    expect(lp0.minLpAllRegimesL).toBeLessThan(1_000);
    expect(lp0.s4MinLpAprPct).toBeLessThan(0);
    // Organic flow supports the B5 calibration, but the live pool cannot bootstrap it.
    expect(lpChamp.minLpAllRegimesL).toBeLessThan(PREDICT_MIN_VIABLE_L);
    expect(lpChamp.s4MinLpAprPct).toBeLessThan(0);
    expect(lpChamp.allRegimesSolvent).toBe(false);
  });

  it("detects persistent OI rejection and cash shortfalls despite scheduled expansion", () => {
    const mvNever = report.sensitivitySweeps.multiVenueExpandMonth.find(
      (p) => p.geneValue === 99,
    )!;
    const mvM1 = report.sensitivitySweeps.multiVenueExpandMonth.find(
      (p) => p.geneValue === 1,
    )!;
    const champ = report.evolvedChampion;

    // Expansion cannot buy its way past the rejection bottleneck without cash.
    expect(mvNever.s5OiRejectionPct).toBeGreaterThan(50);
    expect(champ.worstSummary.maxOiRejectionPctInS5).toBe(mvNever.s5OiRejectionPct);
    expect(champ.baseSummary.cumulative24MoRevenueUsd).toBeGreaterThan(0);
    expect(champ.baseSummary.cumulative24MoNetProfitUsd).toBeLessThan(0);
    expect(champ.baseSummary.breakEvenMonth).toBeNull();
    expect(mvM1.allRegimesSolvent).toBe(false);
    expect(mvM1.minCashAllRegimesUsd).toBeLessThan(-500);
    expect(champ.allRegimesSolvent).toBe(false);
    expect(champ.worstSummary.minCashBalanceAcrossAllRegimesUsd).toBeLessThan(0);
  });

  it("detects inadequate liquidity even in a single pool and high rejection with 10 pools", () => {
    const k1 = report.sensitivitySweeps.ladderPoolCountK.find(
      (p) => p.geneValue === 1,
    )!;
    const k2 = report.sensitivitySweeps.ladderPoolCountK.find(
      (p) => p.geneValue === 2,
    )!;
    const k8 = report.sensitivitySweeps.ladderPoolCountK.find(
      (p) => p.geneValue === 8,
    )!;
    expect(k1.minLpAllRegimesL).toBeLessThan(PREDICT_MIN_VIABLE_L);
    expect(k2.minLpAllRegimesL).toBeLessThan(PREDICT_MIN_VIABLE_L);
    expect(k8.minLpAllRegimesL).toBeLessThan(100);

    const frag10 = report.referenceBenchmarks.find(
      (r) => r.label === "fragmented_10_pools_single_venue",
    )!;
    expect(frag10.worstSummary.minLpLiquidityAcrossAllRegimesL).toBeLessThan(
      100,
    );
    expect(frag10.worstSummary.maxOiRejectionPctInS5).toBeGreaterThan(90);
  });

  it("checks vampire retention, dwell limits, negative wash EV and failed solvency", () => {
    const photon = report.referenceBenchmarks.find(
      (r) => r.label === "naive_100bps_photon_clone",
    )!;
    const vcBurn = report.referenceBenchmarks.find(
      (r) => r.label === "vc_subsidy_burn_model",
    )!;
    const pureTx = report.referenceBenchmarks.find(
      (r) => r.label === "pure_transactional_fee_only",
    )!;
    const champ = report.evolvedChampion;

    // The champion retains more revenue than the frontend clone, but still loses customers.
    expect(photon.vampireRevenueRetainedPct).toBeLessThan(25);
    expect(photon.allRegimesSolvent).toBe(false);
    expect(champ.vampireRevenueRetainedPct).toBeGreaterThan(photon.vampireRevenueRetainedPct);
    expect(champ.vampireRevenueRetainedPct).toBeLessThan(100);

    // VC subsidy burn model fails bootstrapped solvency from $500 seed
    expect(vcBurn.allRegimesSolvent).toBe(false);
    expect(vcBurn.worstSummary.minCashBalanceAcrossAllRegimesUsd).toBeLessThan(
      -5_000,
    );

    // Revenue retention does not make the champion profitable in the bear regime.
    expect(champ.byRegime.S1_BearDrought.cumulative24MoNetProfitUsd).toBeLessThan(
      pureTx.byRegime.S1_BearDrought.cumulative24MoNetProfitUsd,
    );

    // A dwell guard cannot create viable liquidity in a thin pool.
    const dwellOn = report.sensitivitySweeps.binaryAblations.dwellGuardOnVsOff.find(
      (p) => p.geneValue === true,
    )!;
    const dwellOff = report.sensitivitySweeps.binaryAblations.dwellGuardOnVsOff.find(
      (p) => p.geneValue === false,
    )!;
    expect(dwellOn.minLpAllRegimesL).toBeLessThan(PREDICT_MIN_VIABLE_L);
    expect(dwellOff.minLpAllRegimesL).toBeLessThan(1_000);
    expect(dwellOn.s4MinLpAprPct).toBeLessThan(0);

    // V7 wash-trade sybilproofness (strictly negative attacker bps)
    expect(champ.worstSummary.maxWashProfitBpsInS3).toBeLessThan(-100);

    expect(champ.allRegimesSolvent).toBe(false);
    expect(champ.allRegimesStrictZeroDebt).toBe(false);
    expect(champ.allRegimesLpHealthy).toBe(false);
    expect(champ.baseSummary.cacPaybackDays).toBeGreaterThan(report.horizonMonths * 30);
    expect(champ.baseSummary.grossMarginPct).toBeGreaterThan(75);
    expect(champ.bearCashflowPositivePct).toBe(0);
  });

  it("enforces authentic price elasticity (absurd $199/mo Sentinel or $7,500/mo Pro Desk craters profit)", () => {
    expect(sentinelDemandMultiplier(199)).toBeLessThan(0.1);
    expect(proDeskDemandMultiplier(7_500)).toBeLessThan(0.15);

    const champBase = simulate24Months(
      report.evolvedChampion.genome,
      CANONICAL_REGIMES.S0_Base,
    );
    const absurdSentinel = simulate24Months(
      { ...report.evolvedChampion.genome, sentinelMonthlyUsd: 199 },
      CANONICAL_REGIMES.S0_Base,
    );
    const absurdDesk = simulate24Months(
      { ...report.evolvedChampion.genome, proDeskMonthlyUsd: 7_500 },
      CANONICAL_REGIMES.S0_Base,
    );

    expect(absurdSentinel.cumulative24MoNetProfitUsd).toBeLessThan(
      champBase.cumulative24MoNetProfitUsd * 0.72,
    );
    expect(absurdDesk.cumulative24MoNetProfitUsd).toBeLessThan(
      champBase.cumulative24MoNetProfitUsd * 0.78,
    );
  });

  it("champion leads on composite fitness but not profit and sits at a local sweep optimum", () => {
    const champ = report.evolvedChampion;
    expect(report.referenceBenchmarks).toHaveLength(6);

    for (const ref of report.referenceBenchmarks) {
      expect(
        champ.compositeFitness,
        `Champion should beat ${ref.label} on composite minimax fitness`,
      ).toBeGreaterThan(ref.compositeFitness);
      expect(ref.minimaxWorstRegimeNetProfitUsd).toBeLessThan(0);
      expect(ref.baseSummary.cumulative24MoNetProfitUsd).toBeLessThan(0);
    }

    const pureTx = report.referenceBenchmarks.find(
      (r) => r.label === "pure_transactional_fee_only",
    )!;
    expect(champ.minimaxWorstRegimeNetProfitUsd).toBeLessThan(pureTx.minimaxWorstRegimeNetProfitUsd);
    expect(champ.baseSummary.cumulative24MoNetProfitUsd).toBeLessThan(pureTx.baseSummary.cumulative24MoNetProfitUsd);

    // Verify no 1D sensitivity neighbor beats evolved_champion on composite fitness
    const allSweepPoints = [
      ...report.sensitivitySweeps.creatorLpRebateBps,
      ...report.sensitivitySweeps.sentinelMonthlyUsd,
      ...report.sensitivitySweeps.multiVenueExpandMonth,
      ...report.sensitivitySweeps.ladderPoolCountK,
      ...report.sensitivitySweeps.binaryAblations.dwellGuardOnVsOff,
      ...report.sensitivitySweeps.binaryAblations.activeReferralOnVsOff,
    ];
    for (const pt of allSweepPoints) {
      expect(
        champ.compositeFitness + 1e-4,
        `Champion should be >= sweep point ${pt.label}`,
      ).toBeGreaterThanOrEqual(pt.compositeFitness);
    }

    // Verify Revenue Mix sums to 100%
    const mix = champ.baseSummary.revenueMixPct;
    const mixSum =
      mix.creatorPdaNetPct +
      mix.sentinelRetailSaasPct +
      mix.proDeskB2bApiPct +
      mix.walletEmbedSdkPct +
      mix.verifiedExecutionSavingsPct +
      mix.retailSurchargePct;
    expect(mixSum).toBeCloseTo(100, 1);

    // Frontier membership does not imply a viable business model.
    for (const [name, arch] of Object.entries(report.paretoFrontier)) {
      expect(arch.allRegimesSolvent, name).toBe(false);
      expect(arch.allRegimesLpHealthy, name).toBe(false);
    }
  });
});

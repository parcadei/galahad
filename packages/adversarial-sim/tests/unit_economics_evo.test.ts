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

  it("matches exact B5 142-week LP calibration and enforces LP insolvency at 0 bps vs solvency at evolved G1", () => {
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
    // Evolved G1 stays >= 50,000 across ALL 6 stress regimes
    expect(lpChamp.minLpAllRegimesL).toBeGreaterThanOrEqual(
      PREDICT_MIN_VIABLE_L,
    );
    expect(lpChamp.s4MinLpAprPct).toBeGreaterThan(18);
    expect(lpChamp.compositeFitness).toBeGreaterThan(lp0.compositeFitness + 20);
  });

  it("enforces B1 Phoenix $247k OI ceiling vs multi-venue Drift/Jupiter expansion and Month-1 cash constraint", () => {
    const mvNever = report.sensitivitySweeps.multiVenueExpandMonth.find(
      (p) => p.geneValue === 99,
    )!;
    const mvM1 = report.sensitivitySweeps.multiVenueExpandMonth.find(
      (p) => p.geneValue === 1,
    )!;
    const mvChamp = report.sensitivitySweeps.multiVenueExpandMonth.find(
      (p) =>
        p.geneValue === report.evolvedChampion.genome.multiVenueExpandMonth,
    )!;

    // Phoenix-only rejects >90% of S5 qualified Shield vaults & loses >$400k profit
    expect(mvNever.s5OiRejectionPct).toBeGreaterThan(90);
    expect(mvChamp.s5OiRejectionPct).toBeLessThan(15);
    expect(mvChamp.base24MoNetProfitUsd).toBeGreaterThan(
      mvNever.base24MoNetProfitUsd + 400_000,
    );

    // Rushing $1,500 multi-venue outlay on Day 1 from $500 seed breaches bootstrapped solvency
    expect(mvM1.allRegimesSolvent).toBe(false);
    expect(mvM1.minCashAllRegimesUsd).toBeLessThan(-500);
    // Evolved multi-venue month (self-funded by Day-30 CFA cash) stays strictly zero-debt
    expect(mvChamp.allRegimesSolvent).toBe(true);
    expect(mvChamp.minCashAllRegimesUsd).toBeGreaterThanOrEqual(0);
  });

  it("enforces Easley-Kleinberg K=1 pool concentration cliff and exposes fragmented 10-pool collapse", () => {
    const k1 = report.sensitivitySweeps.ladderPoolCountK.find(
      (p) => p.geneValue === 1,
    )!;
    const k2 = report.sensitivitySweeps.ladderPoolCountK.find(
      (p) => p.geneValue === 2,
    )!;
    const k8 = report.sensitivitySweeps.ladderPoolCountK.find(
      (p) => p.geneValue === 8,
    )!;
    expect(k1.minLpAllRegimesL).toBeGreaterThanOrEqual(PREDICT_MIN_VIABLE_L);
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

  it("enforces Vampire Fork (S2), V12 Flash-LP Dwell Guard (S3), V7 Wash-Trade Proof & Bootstrapped Solvency", () => {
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

    // Vampire fork crushes pure 100-bps frontend clone (<25% retained) while champion retains >=80%
    expect(photon.vampireRevenueRetainedPct).toBeLessThan(25);
    expect(photon.allRegimesSolvent).toBe(false);
    expect(champ.vampireRevenueRetainedPct).toBeGreaterThanOrEqual(80);

    // VC subsidy burn model fails bootstrapped solvency from $500 seed
    expect(vcBurn.allRegimesSolvent).toBe(false);
    expect(vcBurn.worstSummary.minCashBalanceAcrossAllRegimesUsd).toBeLessThan(
      -5_000,
    );

    // Pure transactional gets crushed in S1 6-month -70% Bear Drought vs champion
    expect(champ.byRegime.S1_BearDrought.cumulative24MoNetProfitUsd).toBeGreaterThan(
      pureTx.byRegime.S1_BearDrought.cumulative24MoNetProfitUsd * 10,
    );

    // V12 Dwell Guard binary life-or-death check
    const dwellOn = report.sensitivitySweeps.binaryAblations.dwellGuardOnVsOff.find(
      (p) => p.geneValue === true,
    )!;
    const dwellOff = report.sensitivitySweeps.binaryAblations.dwellGuardOnVsOff.find(
      (p) => p.geneValue === false,
    )!;
    expect(dwellOn.minLpAllRegimesL).toBeGreaterThanOrEqual(
      PREDICT_MIN_VIABLE_L,
    );
    expect(dwellOff.minLpAllRegimesL).toBeLessThan(1_000);
    expect(dwellOn.compositeFitness).toBeGreaterThan(
      dwellOff.compositeFitness + 15,
    );

    // V7 wash-trade sybilproofness (strictly negative attacker bps)
    expect(champ.worstSummary.maxWashProfitBpsInS3).toBeLessThan(-100);

    // Champion bootstrapped solvency, Hormozi <30d CFA payback & Bear cashflow positivity
    expect(champ.allRegimesSolvent).toBe(true);
    expect(champ.allRegimesStrictZeroDebt).toBe(true);
    expect(champ.allRegimesLpHealthy).toBe(true);
    expect(champ.baseSummary.cacPaybackDays).toBeLessThan(30);
    expect(champ.baseSummary.grossMarginPct).toBeGreaterThan(85);
    expect(champ.bearCashflowPositivePct).toBe(100);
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

  it("evolved champion strictly dominates ALL 6 reference business models and sits at local optimum across sweeps", () => {
    const champ = report.evolvedChampion;
    expect(report.referenceBenchmarks).toHaveLength(6);

    for (const ref of report.referenceBenchmarks) {
      expect(
        champ.compositeFitness,
        `Champion should beat ${ref.label} on composite minimax fitness`,
      ).toBeGreaterThan(ref.compositeFitness);
      expect(
        champ.minimaxWorstRegimeNetProfitUsd,
        `Champion should beat ${ref.label} on worst-regime minimax profit`,
      ).toBeGreaterThan(ref.minimaxWorstRegimeNetProfitUsd);
      expect(
        champ.baseSummary.cumulative24MoNetProfitUsd,
        `Champion should beat ${ref.label} on Base 24m net profit`,
      ).toBeGreaterThan(ref.baseSummary.cumulative24MoNetProfitUsd);
    }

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

    // Verify all 5 Pareto frontier archetypes are solvent & LP-healthy
    for (const [name, arch] of Object.entries(report.paretoFrontier)) {
      expect(arch.allRegimesSolvent, `${name} must be solvent`).toBe(true);
      expect(arch.allRegimesLpHealthy, `${name} must keep LP healthy`).toBe(
        true,
      );
    }
  });
});

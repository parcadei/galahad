import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as m from "../src/index.js";

const testDir = dirname(fileURLToPath(import.meta.url));

function makeLcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Evolved champion geometry from §0 of galahad-dark-strategies-and-cartel-redteam
const CHAMP_ENTRY = 61.47;
const CHAMP_COLLATERAL = 6_000;
const CHAMP_LEVERAGE = 13;
const CHAMP_NOTIONAL = CHAMP_COLLATERAL * CHAMP_LEVERAGE; // $78,000
const CHAMP_SIZE_SOL = CHAMP_NOTIONAL / CHAMP_ENTRY; // 1,268.911664 SOL
const CHAMP_MMR = 0.02;
const CHAMP_LIQ0 = (CHAMP_NOTIONAL - CHAMP_COLLATERAL) / (CHAMP_SIZE_SOL * (1 - CHAMP_MMR)); // $57.89953
const CHAMP_STATIC_ESC = CHAMP_ENTRY - 0.36 * (CHAMP_ENTRY - CHAMP_LIQ0); // $60.1846
// Exact asymmetric Short mirror of evolved champion: entry * (1 + 1/L) / (1 + mmr)
const CHAMP_SHORT_LIQ0 = (CHAMP_NOTIONAL + CHAMP_COLLATERAL) / (CHAMP_SIZE_SOL * (1 + CHAMP_MMR)); // $64.90049
const CHAMP_SHORT_STATIC_ESC = CHAMP_ENTRY + 0.36 * (CHAMP_SHORT_LIQ0 - CHAMP_ENTRY); // $62.70498

describe("Big-Brain Cartel & Dark-Strategy Counter-Defenses (cartel_defenses.ts)", () => {
  describe("Module 1: Anti-Stop-Hunt Minimax Jitter & Cross-Asset Escape", () => {
    it("maps private positionSaltHash deterministically and uniformly across [0.28, 0.52] without clustering", () => {
      const a = m.computeRandomizedEscapeBand({
        entryPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_LIQ0,
        positionSaltHash: m.fnv1a32("walletA:SOL-PERP:478730001"),
      });
      const aRepeat = m.computeRandomizedEscapeBand({
        entryPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_LIQ0,
        positionSaltHash: "walletA:SOL-PERP:478730001",
      });
      expect(a).toEqual(aRepeat);

      // Strict ordering: liqPrice < bandMinPrice <= triggerPrice <= bandMaxPrice < entryPrice
      expect(a.bandMinPrice).toBeGreaterThan(CHAMP_LIQ0);
      expect(a.triggerPrice).toBeGreaterThanOrEqual(a.bandMinPrice);
      expect(a.triggerPrice).toBeLessThanOrEqual(a.bandMaxPrice);
      expect(a.bandMaxPrice).toBeLessThan(CHAMP_ENTRY);
      expect(a.triggerFracOfLiq).toBeGreaterThanOrEqual(0.28);
      expect(a.triggerFracOfLiq).toBeLessThanOrEqual(0.52);

      // Even sequential integer salts spread uniformly across the minimax band (no stop cluster!)
      const n = 4_000;
      const fracs: number[] = [];
      const quartileCounts = [0, 0, 0, 0];
      for (let i = 0; i < n; i++) {
        const res = m.computeRandomizedEscapeBand({
          entryPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_LIQ0,
          positionSaltHash: i,
        });
        expect(res.triggerFracOfLiq).toBeGreaterThanOrEqual(0.28);
        expect(res.triggerFracOfLiq).toBeLessThanOrEqual(0.52);
        fracs.push(res.triggerFracOfLiq);
        const qIdx = Math.min(3, Math.floor(((res.triggerFracOfLiq - 0.28) / 0.24) * 4));
        quartileCounts[qIdx]++;
      }
      const mean = fracs.reduce((s, x) => s + x, 0) / n;
      const variance = fracs.reduce((s, x) => s + (x - mean) ** 2, 0) / n;
      // Uniform[0.28, 0.52]: theoretical mean = 0.40 (SE = 0.0011), std = 0.24 / sqrt(12) = 0.06928
      expect(mean).toBeCloseTo(0.4, 2);
      expect(Math.sqrt(variance)).toBeCloseTo(0.24 / Math.sqrt(12), 2);
      // Every quartile bin must contain ~25% (+/- 3%) of positions
      for (const count of quartileCounts) {
        expect(count / n).toBeGreaterThan(0.22);
        expect(count / n).toBeLessThan(0.28);
      }
    });

    it("blocks single-venue Phoenix spoof wicks, gates 1-slot dips, slices 2-slot dips, and bypasses dwell on systemic cascades", () => {
      // 1. Price above trigger -> hold
      const calm = m.evaluateCrossAssetEscape({
        spotSol: 61.2,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_STATIC_ESC,
        pythSol: 61.21,
        btcReturn2s: -0.001,
        solVelocity5sPct: -0.3,
        consecutiveSlotsBelow: 0,
      });
      expect(calm.action).toBe("hold");
      expect(calm.slices).toEqual([]);

      // 2. Coordinated single-venue Phoenix stop-hunt wick: Phoenix dumped to $59.50 while Pyth stayed $61.40!
      const spoofWick = m.evaluateCrossAssetEscape({
        spotSol: 59.5,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_STATIC_ESC,
        pythSol: 61.4,
        btcReturn2s: -0.0005,
        solVelocity5sPct: -0.2,
        consecutiveSlotsBelow: 3, // Even across 3 slots, huge oracle divergence blocks spoof!
      });
      expect(spoofWick.dualOracleConfirmed).toBe(false);
      expect(spoofWick.oracleDivergenceRatio).toBeGreaterThan(0.03);
      expect(spoofWick.action).toBe("hold");
      expect(spoofWick.reason).toBe("unconfirmed_single_venue_spoof_wick");

      // 3. Confirmed dual-oracle localized dip on slot 1 -> hold (awaiting 2-slot 800ms dwell)
      const oneSlotDip = m.evaluateCrossAssetEscape({
        spotSol: 60.1,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_STATIC_ESC,
        pythSol: 60.2, // |60.10 - 60.20| / 60.20 = 0.00166 <= 0.005
        btcReturn2s: -0.002,
        solVelocity5sPct: -0.6,
        consecutiveSlotsBelow: 1,
      });
      expect(oneSlotDip.dualOracleConfirmed).toBe(true);
      expect(oneSlotDip.dwellSatisfied).toBe(false);
      expect(oneSlotDip.action).toBe("hold");
      expect(oneSlotDip.reason).toBe("awaiting_dwell_slot_confirmation");

      // 4. Confirmed localized dip persisting >= 2 slots -> sliced_twap [0.40, 0.35, 0.25] with +40bps recovery abort
      const twoSlotDip = m.evaluateCrossAssetEscape({
        spotSol: 60.1,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_STATIC_ESC,
        pythSol: 60.15,
        btcReturn2s: -0.002,
        solVelocity5sPct: -0.8,
        consecutiveSlotsBelow: 2,
      });
      expect(twoSlotDip.action).toBe("sliced_twap");
      expect(twoSlotDip.slices).toEqual([0.4, 0.35, 0.25]);
      expect(twoSlotDip.abortRecoveryPrice).toBeCloseTo(CHAMP_STATIC_ESC * 1.004, 8);
      expect(twoSlotDip.bypassedDwell).toBe(false);

      // 5. Genuine systemic BTC crash (-0.8% in 2s) -> immediately bypasses dwell on slot 1 -> full_flatten!
      const btcCascade = m.evaluateCrossAssetEscape({
        spotSol: 60.05,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_STATIC_ESC,
        pythSol: 60.8, // even if Pyth lags 1 slot
        btcReturn2s: -0.008,
        solVelocity5sPct: -0.9,
        consecutiveSlotsBelow: 1,
      });
      expect(btcCascade.action).toBe("full_flatten");
      expect(btcCascade.slices).toEqual([1]);
      expect(btcCascade.systemicCascade).toBe(true);
      expect(btcCascade.bypassedDwell).toBe(true);

      // 6. Genuine SOL velocity cascade (-1.8% in 5s) -> immediate full_flatten!
      const solCascade = m.evaluateCrossAssetEscape({
        spotSol: 60.0,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_STATIC_ESC,
        pythSol: 60.05,
        btcReturn2s: -0.002,
        solVelocity5sPct: -1.8,
        consecutiveSlotsBelow: 0,
      });
      expect(solCascade.action).toBe("full_flatten");
      expect(solCascade.slices).toEqual([1]);
      expect(solCascade.bypassedDwell).toBe(true);
    });

    it("rejects invalid inputs with RangeError", () => {
      expect(() =>
        m.computeRandomizedEscapeBand({
          entryPrice: 60,
          liqPrice: 62, // liq >= entry invalid for long
          positionSaltHash: 42,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeRandomizedEscapeBand({
          entryPrice: 60,
          liqPrice: 55,
          positionSaltHash: -1,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeRandomizedEscapeBand({
          entryPrice: 60,
          liqPrice: 55,
          positionSaltHash: "",
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeRandomizedEscapeBand({
          entryPrice: 60,
          liqPrice: 55,
          positionSaltHash: 1,
          minFrac: 0.6,
          maxFrac: 0.4,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateCrossAssetEscape({
          spotSol: Number.NaN,
          entryPrice: 61,
          triggerPrice: 60,
          pythSol: 61,
          btcReturn2s: 0,
          solVelocity5sPct: 0,
          consecutiveSlotsBelow: 0,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateCrossAssetEscape({
          spotSol: 60,
          entryPrice: 61,
          triggerPrice: 60,
          pythSol: 60,
          btcReturn2s: 0,
          solVelocity5sPct: 0,
          consecutiveSlotsBelow: -1,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Module 2: BTC Lead-Lag & MM Quote-Pull Liquidity Haircut", () => {
    it("matches exact §2.2 Cont–Kukanov–Stoikov / crumbling-quote calibration across calm, -1% BTC, and extreme quote-pull", () => {
      // Calm + deadzone (-20 bps < 25 bps deadzone)
      const calm = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: -0.002,
        bookCancelRate: 0,
      });
      expect(calm.effectiveDepthRetention).toBeCloseTo(0.65, 10);
      expect(calm.impactMultiplierVsFullBook).toBeCloseTo(1 / 0.65, 10);
      expect(calm.shouldPreemptivelyDeleverage).toBe(false);
      expect(calm.recommendedPreemptiveTrimFrac).toBe(0);

      // -1.0% 2s BTC shock before Phoenix cancels complete (§2.2: r_D^eff = 0.65 * exp(-140 * 0.0075) = 0.22746 <= 0.30)
      const btcShock = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: -0.01,
        bookCancelRate: 0,
      });
      const expected = 0.65 * Math.exp(-140 * 0.0075);
      expect(btcShock.effectiveDepthRetention).toBeCloseTo(expected, 10);
      expect(btcShock.effectiveDepthRetention).toBeCloseTo(0.22746, 4);
      expect(btcShock.shouldPreemptivelyDeleverage).toBe(true);
      expect(btcShock.recommendedPreemptiveTrimFrac).toBeGreaterThan(0.5);
      expect(btcShock.recommendedPreemptiveTrimFrac).toBeLessThan(1.0);

      // Pure crumbling-quote cancellation wave (90% bids canceled even before BTC moves!)
      const cancelWave = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: 0,
        bookCancelRate: 0.9,
      });
      // 0.65 * (1 - 0.60 * 0.90) = 0.65 * 0.46 = 0.299 <= 0.30 -> pre-emptive alert fires!
      expect(cancelWave.effectiveDepthRetention).toBeCloseTo(0.299, 6);
      expect(cancelWave.shouldPreemptivelyDeleverage).toBe(true);
      expect(cancelWave.recommendedPreemptiveTrimFrac).toBeGreaterThanOrEqual(0.35);

      // Apex MM cartel quote-pull (-2.8% BTC + 95% cancels) hits 0.08 floor -> 12.5x impact & 100% trim
      const apexPull = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: -0.028,
        bookCancelRate: 0.95,
      });
      expect(apexPull.effectiveDepthRetention).toBeCloseTo(0.08, 10);
      expect(apexPull.impactMultiplierVsFullBook).toBeCloseTo(12.5, 10);
      expect(apexPull.shouldPreemptivelyDeleverage).toBe(true);
      expect(apexPull.recommendedPreemptiveTrimFrac).toBeCloseTo(1.0, 10);
    });

    it("enforces monotonicity with shock severity and rejects invalid domains", () => {
      const drops = [0, -0.003, -0.006, -0.01, -0.02, -0.04];
      let prevRet = Infinity;
      let prevTrim = -1;
      for (const drop of drops) {
        const res = m.computeLeadLagLiquidityHaircut({
          btcReturn2s: drop,
          bookCancelRate: 0.25,
        });
        expect(res.effectiveDepthRetention).toBeLessThanOrEqual(prevRet + 1e-12);
        expect(res.recommendedPreemptiveTrimFrac).toBeGreaterThanOrEqual(prevTrim - 1e-12);
        prevRet = res.effectiveDepthRetention;
        prevTrim = res.recommendedPreemptiveTrimFrac;
      }

      expect(() =>
        m.computeLeadLagLiquidityHaircut({ btcReturn2s: Number.NaN, bookCancelRate: 0 }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeLeadLagLiquidityHaircut({ btcReturn2s: 0, bookCancelRate: -0.1 }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeLeadLagLiquidityHaircut({
          btcReturn2s: 0,
          bookCancelRate: 0,
          baseRetention: 0.3,
          minRetention: 0.5,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Module 3: Clayton Copula Contagion & USDC Depeg Collateral Guard", () => {
    it("computes exact closed-form Clayton conditional inverse without FP64 overflow and matches theoretical lower-tail dependence", () => {
      expect(m.claytonLowerTailDependence(2)).toBeCloseTo(0.70710678, 6);
      expect(m.claytonLowerTailDependence(5)).toBeCloseTo(0.87055056, 6);
      expect(m.claytonLowerTailDependence(10)).toBeCloseTo(0.93303299, 6);
      expect(m.claytonLowerTailDependence(30)).toBeCloseTo(0.97715997, 6);

      // Exact algebraic check at u1 = 0.05, v = 0.5, theta = 10
      const u2 = m.sampleClaytonConditional(0.05, 0.5, 10);
      const direct = Math.pow(
        Math.pow(0.05, -10) * (Math.pow(0.5, -10 / 11) - 1) + 1,
        -0.1,
      );
      expect(u2).toBeCloseTo(direct, 10);

      // Overflow stress test: naive u1^(-theta) = (1e-9)^(-100) = 1e900 = Infinity,
      // but log-space implementation stays strictly finite in [1e-9, 1 - 1e-9]!
      const extreme = m.sampleClaytonConditional(1e-9, 0.5, 100);
      expect(Number.isFinite(extreme)).toBe(true);
      expect(extreme).toBeGreaterThanOrEqual(1e-9);
      expect(extreme).toBeLessThanOrEqual(1 - 1e-9);

      // Deterministic empirical lower-tail verification at theta = 10 (lambda_L = 0.9330)
      const rand = makeLcg(20261207);
      const q = 0.005;
      const draws = 4_000;
      let jointTailHits = 0;
      for (let i = 0; i < draws; i++) {
        // Condition on u1 in (0, q]
        const u1 = Math.max(1e-8, rand() * q);
        const v = Math.max(1e-8, rand());
        const sampleU2 = m.sampleClaytonConditional(u1, v, 10);
        if (sampleU2 <= q) jointTailHits++;
      }
      const empiricalConditionalProb = jointTailHits / draws;
      // Analytical conditional tail probability C_theta(q, q)/q is close to lambda_L = 0.9330
      expect(empiricalConditionalProb).toBeGreaterThan(0.9);
      expect(empiricalConditionalProb).toBeLessThan(0.97);
    });

    it("quantifies SVB-scale USDC depeg liq shift, gross-up, emergency unwind, and contagion leverage cap", () => {
      // Exact §3.1 SVB-scale depeg ($0.88 USDC) on evolved_champion
      const svb = m.evaluateCopulaContagionAndDepeg({
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        markPrice: CHAMP_ENTRY,
        mmr: CHAMP_MMR,
        usdcPriceUsd: 0.88,
        usdcConfUsd: 0,
        estimatedTailDepLambdaL: 0.933, // Clayton theta = 10
        rollingSolVolAnnual: 1.4,
        baseLeverage: CHAMP_LEVERAGE,
      });
      expect(svb.effectiveCollateralUsd).toBeCloseTo(5_280, 6);
      expect(svb.nominalLiqPrice).toBeCloseTo(57.89953, 4);
      expect(svb.effectiveLiqPrice).toBeCloseTo(58.47852, 4);
      expect(svb.headroomLossPct).toBeCloseTo(16.216, 2);
      expect(svb.liqShiftPctOfMark).toBeCloseTo(0.9419, 3);
      expect(svb.shieldGrossUpFactor).toBeCloseTo(1 / 0.88, 8);
      expect(svb.emergencyDepegUnwind).toBe(true);
      expect(svb.dynamicFactorKellyCashFloor).toBeCloseTo(0.05 + 0.3 * 0.933, 8);
      expect(svb.contagionLeverageCap).toBe(6);
      expect(svb.contagionRegimeTriggered).toBe(true);

      // Integrates seamlessly into compiled optimizeFactorKelly!
      const kelly = m.optimizeFactorKelly(
        [
          { marketProb: 0.45, beliefProb: 0.55 },
          { marketProb: 0.48, beliefProb: 0.58 },
        ],
        [0.933, 0.933],
        svb.dynamicFactorKellyCashFloor,
      );
      expect(kelly.cashFraction).toBeGreaterThanOrEqual(svb.dynamicFactorKellyCashFloor - 1e-9);

      // Calm regime with USDC slightly above $1.00 ($1.003) -> never credits above par, keeps 13x
      const calm = m.evaluateCopulaContagionAndDepeg({
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        markPrice: CHAMP_ENTRY,
        usdcPriceUsd: 1.003,
        usdcConfUsd: 0.0005,
        estimatedTailDepLambdaL: 0.25,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
      });
      expect(calm.usdcHaircutFactor).toBe(1);
      expect(calm.effectiveCollateralUsd).toBe(CHAMP_COLLATERAL);
      expect(calm.headroomLossPct).toBe(0);
      expect(calm.shieldGrossUpFactor).toBe(1);
      expect(calm.emergencyDepegUnwind).toBe(false);
      expect(calm.contagionLeverageCap).toBe(13);

      // Pyth 2-sigma confidence haircut reduces effective collateral even at $0.995 nominal
      const wideConf = m.evaluateCopulaContagionAndDepeg({
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        markPrice: CHAMP_ENTRY,
        usdcPriceUsd: 0.995,
        usdcConfUsd: 0.01, // 0.995 - 0.02 = 0.975
        estimatedTailDepLambdaL: 0.85,
        rollingSolVolAnnual: 0.9,
        baseLeverage: 4, // baseLeverage < 6 stays 4
      });
      expect(wideConf.usdcHaircutFactor).toBeCloseTo(0.975, 10);
      expect(wideConf.effectiveCollateralUsd).toBeCloseTo(5_850, 6);
      expect(wideConf.emergencyDepegUnwind).toBe(false);
      expect(wideConf.contagionLeverageCap).toBe(4);
    });

    it("rejects invalid copula and depeg inputs", () => {
      expect(() => m.sampleClaytonConditional(-0.1, 0.5, 5)).toThrow(RangeError);
      expect(() => m.sampleClaytonConditional(0.5, 1.2, 5)).toThrow(RangeError);
      expect(() => m.sampleClaytonConditional(0.5, 0.5, 0)).toThrow(RangeError);
      expect(() => m.sampleClaytonConditional(0.5, 0.5, -2)).toThrow(RangeError);
      expect(() =>
        m.evaluateCopulaContagionAndDepeg({
          collateralUsd: 6000,
          sizeSol: 100,
          entryPrice: 61,
          markPrice: 61,
          usdcPriceUsd: 1,
          estimatedTailDepLambdaL: 1.5,
          rollingSolVolAnnual: 0.8,
          baseLeverage: 10,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateCopulaContagionAndDepeg({
          collateralUsd: 6000,
          sizeSol: 100,
          entryPrice: 61,
          markPrice: 61,
          usdcPriceUsd: 0,
          estimatedTailDepLambdaL: 0.5,
          rollingSolVolAnnual: 0.8,
          baseLeverage: 10,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Module 4: Anti-Pin Split-Strike Laddered OTM $PREDICT Shield", () => {
    it("constructs a cheaper 50/50 split-strike ladder via real pm-AMM quoteSwap, halves pin cliff, and passes calm depth gates", () => {
      // Exact §4.1 BS digital put check: S=61.47, K=56.757, sigma=0.80, 7d -> 0.25313
      expect(m.digitalPutFairPriceBs(61.47, 56.757, 0.8, 7 / 365)).toBeCloseTo(0.25313, 4);

      const ladder = m.buildLadderedOtmShield({
        spotPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_LIQ0,
        collateralUsd: CHAMP_COLLATERAL,
      });

      expect(ladder.totalCoverageUsd).toBeCloseTo(2_940, 6);
      expect(ladder.legs[0].strikePrice).toBeCloseTo(ladder.centerStrikePrice * 1.015, 8);
      expect(ladder.legs[1].strikePrice).toBeCloseTo(ladder.centerStrikePrice * 0.985, 8);
      expect(ladder.pinRiskSmoothingWidthUsd).toBeCloseTo(
        ladder.legs[0].strikePrice - ladder.legs[1].strikePrice,
        10,
      );
      expect(ladder.pinRiskSmoothingWidthUsd).toBeGreaterThan(1.6);

      // Splitting across two pm-AMM pools halves per-pool curve impact -> strictly cheaper than single-strike!
      expect(ladder.ladderedCostUsd).toBeLessThan(ladder.singleStrikeCostUsd);
      expect(ladder.costSavingsUsd).toBeGreaterThan(0);
      expect(ladder.costSavingsPct).toBeGreaterThan(1.0);

      // Halves single-strike binary cliff ($1,470 vs $2,940)
      expect(ladder.maxSingleStrikeCliffUsd).toBeCloseTo(1_470, 6);

      // Calm deep pool (L = 50,000) clears both starvation gates
      expect(ladder.starvationTriggered).toBe(false);
      expect(ladder.fallbackMaxLeverage).toBeNull();
      expect(ladder.legs[0].orderToLRatio).toBeLessThanOrEqual(0.01);
      expect(ladder.legs[1].orderToLRatio).toBeLessThanOrEqual(0.01);
      expect(ladder.legs[0].guardrail.allowed).toBe(true);
      expect(ladder.legs[1].guardrail.allowed).toBe(true);
    });

    it("triggers Shield-Starvation Gate (fallbackMaxLeverage = 5) on cartel pre-buy price spike OR thin-pool depth violation", () => {
      // Attack D4a (price starvation): cartel pre-buys NO on $PREDICT, pushing NO prices 2.5x above fair BS!
      const priceStarved = m.buildLadderedOtmShield({
        spotPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_LIQ0,
        collateralUsd: CHAMP_COLLATERAL,
        liveNoPrices: [0.63, 0.55],
      });
      expect(priceStarved.starvationTriggered).toBe(true);
      expect(priceStarved.fallbackMaxLeverage).toBe(5);
      expect(priceStarved.legs[0].starved).toBe(true);
      expect(priceStarved.legs[0].starvationReasons).toContain(
        "live_no_price_exceeds_fair_bs_multiple",
      );

      // Attack D4a (thin pool): L = 15,000 breaches legOrderUsd / L > 0.01
      const thinPool = m.buildLadderedOtmShield({
        spotPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_LIQ0,
        collateralUsd: CHAMP_COLLATERAL,
        poolLiquidityL: 15_000,
      });
      expect(thinPool.starvationTriggered).toBe(true);
      expect(thinPool.fallbackMaxLeverage).toBe(5);
      expect(thinPool.legs[0].orderToLRatio).toBeGreaterThan(0.01);
      expect(thinPool.legs[0].starvationReasons).toContain(
        "leg_order_to_L_ratio_exceeds_limit",
      );
    });

    it("rejects invalid Shield parameters", () => {
      expect(() =>
        m.buildLadderedOtmShield({
          spotPrice: 60,
          liqPrice: 61,
          collateralUsd: 6000,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.buildLadderedOtmShield({
          spotPrice: 61.47,
          liqPrice: 57.9,
          collateralUsd: 6000,
          liveNoPrices: [0, 0.5],
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.buildLadderedOtmShield({
          spotPrice: 61.47,
          liqPrice: 57.9,
          collateralUsd: 6000,
          poolLiquidityL: 0,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Module 5: Dynamic Collateral-Anchored Funding-Rate Squeeze Guard", () => {
    it("matches all 4 rows of §5.1 table (1x, 10x, 20x, 30x) and mathematically prevents P_liq(t) from overtaking anchoredEscapePrice", () => {
      const baseRate = 0.0000125; // 0.00125%/h (10.95% APR)

      // 1x baseline (168h): $163.80 bleed (2.73%), liq $58.03 -> ok
      const r1x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_LIQ0,
        baseEscapePrice: CHAMP_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
      });
      expect(r1x.accruedFundingUsd).toBeCloseTo(163.8, 2);
      expect(r1x.projectedTotalBleedPct).toBeCloseTo(0.0273, 4);
      expect(r1x.liveLiqPrice).toBeCloseTo(58.031, 2);
      expect(r1x.annualizedFundingApr).toBeCloseTo(0.1095, 4);
      expect(r1x.action).toBe("ok");
      expect(r1x.anchoredEscapePrice).toBeGreaterThan(r1x.liveLiqPrice);

      // 10x elevated (168h): $1,638 bleed (27.3%), liq $59.22 -> deleverage_50
      const r10x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_LIQ0,
        baseEscapePrice: CHAMP_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: 10 * baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
      });
      expect(r10x.accruedFundingUsd).toBeCloseTo(1_638, 2);
      expect(r10x.projectedTotalBleedPct).toBeCloseTo(0.273, 4);
      expect(r10x.liveLiqPrice).toBeCloseTo(59.217, 2);
      expect(r10x.action).toBe("deleverage_50");
      expect(r10x.anchoredEscapePrice).toBeCloseTo(
        r10x.liveLiqPrice + 0.55 * (CHAMP_ENTRY - CHAMP_LIQ0),
        6,
      );

      // 20x squeeze (168h): $3,276 bleed (54.6%), liveLiqPrice $60.53 COLLIDES through static $60.18!
      // Dynamic anchoredEscapePrice rises cleanly ABOVE $60.53 -> collision impossible!
      const r20x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_LIQ0,
        baseEscapePrice: CHAMP_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: 20 * baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
      });
      expect(r20x.accruedFundingUsd).toBeCloseTo(3_276, 2);
      expect(r20x.liveLiqPrice).toBeCloseTo(60.534, 2);
      expect(r20x.liveLiqPrice).toBeGreaterThan(CHAMP_STATIC_ESC);
      expect(r20x.anchoredEscapePrice).toBeGreaterThan(r20x.liveLiqPrice + 1.9);
      expect(r20x.action).toBe("unwind_100");

      // 30x extreme squeeze (168h): $4,914 bleed (81.9%), liveLiqPrice $61.85 ABOVE entry!
      const r30x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_LIQ0,
        baseEscapePrice: CHAMP_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: 30 * baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
      });
      expect(r30x.accruedFundingUsd).toBeCloseTo(4_914, 2);
      expect(r30x.liveLiqPrice).toBeCloseTo(61.851, 2);
      expect(r30x.anchoredEscapePrice).toBeGreaterThan(r30x.liveLiqPrice);
      expect(r30x.action).toBe("unwind_100");
    });

    it("handles sustained high-APR trigger, negative funding (credit), universal anti-collision invariant, and invalid inputs", () => {
      // Sustained high APR (>= 120% APR for >= 3h) triggers deleverage_50 early even at low accrued bleed
      const sustainedHigh = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_LIQ0,
        baseEscapePrice: CHAMP_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: 0.0002, // 175.2% APR
        hoursHeld: 4,
        hoursToExpiry: 6, // total 10h => $156 bleed (2.6%)
        sustainedHighAprHours: 3,
      });
      expect(sustainedHigh.annualizedFundingApr).toBeGreaterThan(1.2);
      expect(sustainedHigh.action).toBe("deleverage_50");
      expect(sustainedHigh.reason).toBe("sustained_high_funding_apr");

      // Transient high APR (< 3h) with low bleed stays ok
      const transientHigh = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_LIQ0,
        baseEscapePrice: CHAMP_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: 0.0002,
        hoursHeld: 2,
        hoursToExpiry: 4,
        sustainedHighAprHours: 2,
      });
      expect(transientHigh.action).toBe("ok");

      // Negative funding (shorts pay longs): zero bleed, liveLiqPrice stays at initialLiqPrice
      const negativeFunding = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_LIQ0,
        baseEscapePrice: CHAMP_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -0.0002,
        hoursHeld: 48,
        hoursToExpiry: 120,
      });
      expect(negativeFunding.accruedFundingUsd).toBeLessThan(0);
      expect(negativeFunding.projectedTotalBleedPct).toBe(0);
      expect(negativeFunding.liveLiqPrice).toBe(CHAMP_LIQ0);
      expect(negativeFunding.action).toBe("ok");

      // Universal anti-collision invariant across 0x..50x funding rates
      const minGap = 0.55 * (CHAMP_ENTRY - CHAMP_LIQ0);
      for (let mult = 0; mult <= 50; mult++) {
        const res = m.evaluateFundingSqueezeGuard({
          entryPrice: CHAMP_ENTRY,
          initialLiqPrice: CHAMP_LIQ0,
          baseEscapePrice: CHAMP_STATIC_ESC,
          collateralUsd: CHAMP_COLLATERAL,
          sizeSol: CHAMP_SIZE_SOL,
          currentHourlyFundingRate: mult * 0.0000125,
          hoursHeld: 120,
          hoursToExpiry: 48,
        });
        expect(res.anchoredEscapePrice).toBeGreaterThanOrEqual(res.liveLiqPrice + minGap - 1e-10);
        expect(res.anchoredEscapePrice).toBeGreaterThan(res.liveLiqPrice);
      }

      // Invalid domains throw RangeError
      expect(() =>
        m.evaluateFundingSqueezeGuard({
          entryPrice: 60,
          initialLiqPrice: 65,
          baseEscapePrice: 59,
          collateralUsd: 6000,
          sizeSol: 100,
          currentHourlyFundingRate: 0.0001,
          hoursHeld: 10,
          hoursToExpiry: 10,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateFundingSqueezeGuard({
          entryPrice: CHAMP_ENTRY,
          initialLiqPrice: CHAMP_LIQ0,
          baseEscapePrice: CHAMP_STATIC_ESC,
          collateralUsd: CHAMP_COLLATERAL,
          sizeSol: CHAMP_SIZE_SOL,
          currentHourlyFundingRate: 0.0001,
          hoursHeld: 10,
          hoursToExpiry: 10,
          delevBleedPct: 0.4,
          unwindBleedPct: 0.2,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Module 6: Wash-Proof EV-Capped Jito & Dual-Path SWQoS Budget", () => {
    it("clamps 50x wash-spoofed tip_floor to 25x EMA50, enforces Krishna EV cap, and sizes 70/30 Dual-Path SWQoS", () => {
      const ema50 = 1_641; // Live calm snapshot p50 lamports
      const spoofed50x = 430_000 * 50; // 21,500,000 lamports fake wash-bid!
      const cuLimit = 411_226; // 1.09x tight Phoenix Escape IOC

      const res = m.computeWashProofJitoBudget({
        expectedValueUsd: 2_400,
        solPriceUsd: CHAMP_ENTRY,
        cuLimit,
        observedTipFloorLamports: spoofed50x,
        ema50TipLamports: ema50,
        localPrioMicroLamportsPerCu: 10_015,
      });

      expect(res.shouldSubmit).toBe(true);
      expect(res.washClamped).toBe(true);
      expect(res.sanitizedTipFloorLamports).toBe(Math.ceil(25 * ema50));
      expect(res.totalBudgetLamports).toBeLessThanOrEqual(res.sanitizedTipFloorLamports);
      expect(res.totalBudgetLamports).toBeLessThanOrEqual(res.evCapLamports);
      expect(res.priorityFeeLamports + res.jitoTipLamports).toBe(res.totalBudgetLamports);
      expect(res.priorityFeeLamports).toBeLessThanOrEqual(Math.floor(0.7 * res.totalBudgetLamports));
      expect(res.cuDensityMultVs1400k).toBeCloseTo(1_400_000 / cuLimit, 6);
      expect(res.cuDensityMultVs1400k).toBeGreaterThan(3.4);
      expect(res.enforceJitoDontFront).toBe(true);
      expect(res.maxSlippageBps).toBe(50);

      // Tiny EV below minimum reserve tip -> refuses submission cleanly
      const tinyEv = m.computeWashProofJitoBudget({
        expectedValueUsd: 0.0001,
        solPriceUsd: CHAMP_ENTRY,
        cuLimit,
        observedTipFloorLamports: 10_000,
        ema50TipLamports: ema50,
        localPrioMicroLamportsPerCu: 2_000,
      });
      expect(tinyEv.shouldSubmit).toBe(false);
      expect(tinyEv.totalBudgetLamports).toBe(0);
    });

    it("rejects invalid wash-proof Jito budget inputs with RangeError", () => {
      expect(() =>
        m.computeWashProofJitoBudget({
          expectedValueUsd: -10,
          solPriceUsd: 61.47,
          cuLimit: 411_226,
          observedTipFloorLamports: 10_000,
          ema50TipLamports: 1_500,
          localPrioMicroLamportsPerCu: 2_000,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeWashProofJitoBudget({
          expectedValueUsd: 100,
          solPriceUsd: 0,
          cuLimit: 411_226,
          observedTipFloorLamports: 10_000,
          ema50TipLamports: 1_500,
          localPrioMicroLamportsPerCu: 2_000,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Module 7: Unified Coupled Cartel Defense Coordinator (Round 2 -> Round 3 v3)", () => {
    it("closes the Round-2 stealth sub-threshold funding + USDC depeg + conf compound seam", () => {
      // Exact Round-2 Apex Cartel breaker profile:
      //   10.9x funding (119.4% APR < 120%, 8.5% bleed < 18%) + $0.987 USDC (>= $0.985) + $0.004 Pyth conf!
      const res = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL - 510, // 8.5% funding bled
        accruedFundingUsd: 510,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: CHAMP_ENTRY,
        pythSol: CHAMP_ENTRY,
        baseTriggerPrice: CHAMP_STATIC_ESC,
        btcReturn2s: 0,
        solVelocity5sPct: 0,
        bookCancelRate: 0.05,
        consecutiveSlotsBelow: 0,
        usdcPriceUsd: 0.987, // ABOVE 0.985 emergencyDepegUnwind!
        usdcConfUsd: 0.004, // haircut = 0.979 < 0.980!
        currentHourlyFundingRate: 10.9 * 0.0000125,
        hoursHeld: 48,
        hoursToExpiry: 24,
        estimatedTailDepLambdaL: 0.78,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
      });

      // Coupled joint collateral reflects BOTH funding drain AND 2-sigma USDC haircut!
      expect(res.coupledCollateralUsd).toBeCloseTo((6000 - 510) * 0.979, 2);
      expect(res.coupledLiqPrice).toBeGreaterThan(CHAMP_LIQ0 + 0.45);
      expect(res.coupledEscapePrice).toBeGreaterThan(CHAMP_STATIC_ESC);
      expect(res.hardSafetyFloorPrice).not.toBeNull();
      expect(res.action).toBe("preemptive_trim");
      expect(res.trimFraction).toBe(0.5);
      expect(res.preemptiveTriggered).toBe(true);
    });

    it("catches SOL-led 2026-02-06 crumbling-quote cliffs ahead of BTC and escalates thin-book TWAP to full_flatten", () => {
      // SOL drops -2.1% in 5s while BTC 2s return is only -0.35% (below -0.6% BTC cascade threshold!)
      const solLedCliff = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: CHAMP_ENTRY * 0.982,
        pythSol: CHAMP_ENTRY * 0.983,
        baseTriggerPrice: CHAMP_STATIC_ESC,
        btcReturn2s: -0.0035,
        solVelocity5sPct: -2.1,
        bookCancelRate: 0.65,
        consecutiveSlotsBelow: 1,
        usdcPriceUsd: 1.0,
        usdcConfUsd: 0.0005,
        currentHourlyFundingRate: 0.0000125,
        hoursHeld: 2,
        hoursToExpiry: 166,
        estimatedTailDepLambdaL: 0.85,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
        wideLeakSweepFrac: 0.25,
      });

      expect(solLedCliff.coupledDepthRetention).toBeLessThanOrEqual(0.22);
      expect(solLedCliff.action).toBe("full_flatten");
      expect(solLedCliff.trimFraction).toBe(1);
      expect(solLedCliff.preemptiveTriggered).toBe(true);
      expect(solLedCliff.estimatedSlippageFrac).toBeGreaterThan(0.015);
    });

    it("preserves calm D1 anti-stop-hunt spoof rejection and abortable sliced_twap when liquidity is healthy", () => {
      // Single-venue Phoenix spoof wick in calm liquidity -> HOLD (anti-whipsaw preserved!)
      const spoof = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: 59.9,
        pythSol: 61.35, // > 2% oracle divergence
        baseTriggerPrice: CHAMP_STATIC_ESC,
        btcReturn2s: -0.0005,
        solVelocity5sPct: -0.4,
        bookCancelRate: 0.1,
        consecutiveSlotsBelow: 2,
        usdcPriceUsd: 1.0,
        usdcConfUsd: 0.0003,
        currentHourlyFundingRate: 0.0000125,
        hoursHeld: 4,
        hoursToExpiry: 164,
        estimatedTailDepLambdaL: 0.4,
        rollingSolVolAnnual: 0.78,
        baseLeverage: CHAMP_LEVERAGE,
      });
      expect(spoof.action).toBe("hold");
      expect(spoof.trimFraction).toBe(0);

      // Confirmed 2-slot calm localized dip with healthy depth -> sliced_twap [0.4, 0.35, 0.25]!
      const calmDip = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: 60.05,
        pythSol: 60.12,
        baseTriggerPrice: CHAMP_STATIC_ESC,
        btcReturn2s: -0.001,
        solVelocity5sPct: -0.6,
        bookCancelRate: 0.1,
        consecutiveSlotsBelow: 2,
        usdcPriceUsd: 1.0,
        usdcConfUsd: 0.0003,
        currentHourlyFundingRate: 0.0000125,
        hoursHeld: 4,
        hoursToExpiry: 164,
        estimatedTailDepLambdaL: 0.4,
        rollingSolVolAnnual: 0.78,
        baseLeverage: CHAMP_LEVERAGE,
      });
      expect(calmDip.coupledDepthRetention).toBeGreaterThan(0.5);
      expect(calmDip.action).toBe("sliced_twap");
      expect(calmDip.slices).toEqual([0.4, 0.35, 0.25]);
    });

    it("escalates partial preemptive trims to full_flatten whenever post-trim liquidation price would compress remaining headroom (Post-Trim Self-Liquidation Barrier)", () => {
      // Spot has already dropped -2.6% while 65% of bids are canceled -> a partial 60% trim
      // at a loss + slippage would push remaining liquidation price right up against spot!
      const res = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL - 150,
        accruedFundingUsd: 150,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: CHAMP_ENTRY * 0.974,
        pythSol: CHAMP_ENTRY * 0.975,
        baseTriggerPrice: CHAMP_ENTRY * 0.97, // Deep minimax draw (-3.0%)
        btcReturn2s: -0.002,
        solVelocity5sPct: -1.1,
        bookCancelRate: 0.65,
        consecutiveSlotsBelow: 0,
        usdcPriceUsd: 0.995,
        usdcConfUsd: 0.001,
        currentHourlyFundingRate: 0.0000125,
        hoursHeld: 12,
        hoursToExpiry: 156,
        estimatedTailDepLambdaL: 0.8,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
      });

      expect(res.action).toBe("full_flatten");
      expect(res.trimFraction).toBe(1);
      expect(res.preemptiveTriggered).toBe(true);
    });

    it("rejects invalid unified defense inputs with RangeError", () => {
      expect(() =>
        m.evaluateUnifiedCartelDefense({
          initialCollateralUsd: 0,
          nominalCollateralUsd: 6000,
          sizeSol: CHAMP_SIZE_SOL,
          entryPrice: CHAMP_ENTRY,
          spotSol: CHAMP_ENTRY,
          pythSol: CHAMP_ENTRY,
          baseTriggerPrice: CHAMP_STATIC_ESC,
          btcReturn2s: 0,
          solVelocity5sPct: 0,
          bookCancelRate: 0,
          consecutiveSlotsBelow: 0,
          usdcPriceUsd: 1,
          currentHourlyFundingRate: 0,
          hoursHeld: 0,
          hoursToExpiry: 10,
          estimatedTailDepLambdaL: 0.5,
          rollingSolVolAnnual: 0.8,
          baseLeverage: 13,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Short-Side Parity (side: 'short') across Modules 1–5 & 7", () => {
    it("enforces zero Math.random() and zero TypeScript 'any' in cartel_defenses.ts", () => {
      const src = readFileSync(
        resolve(testDir, "../src/cartel_defenses.ts"),
        "utf-8",
      );
      const codeOnly = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(codeOnly).not.toMatch(/Math\s*\.\s*random/);
      expect(codeOnly).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    });

    it("Module 1A (short): maps private positionSaltHash uniformly into upside band (entry < min < trigger < max < shortLiq) and matches blindspot_guards", () => {
      const expectedLiq0 = (CHAMP_ENTRY * (1 + 1 / CHAMP_LEVERAGE)) / (1 + CHAMP_MMR);
      expect(CHAMP_SHORT_LIQ0).toBeCloseTo(expectedLiq0, 10);

      const saltStr = "walletShort:SOL-PERP:478730001";
      const band = m.computeRandomizedEscapeBand({
        entryPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_SHORT_LIQ0,
        positionSaltHash: saltStr,
        side: "short",
      });
      const bandRepeat = m.computeRandomizedEscapeBand({
        entryPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_SHORT_LIQ0,
        positionSaltHash: m.fnv1a32(saltStr),
        side: "short",
      });
      expect(band).toEqual(bandRepeat);

      // Strict upside ordering: entry < bandMinPrice < triggerPrice < bandMaxPrice < shortLiqPrice
      expect(band.bandMinPrice).toBeGreaterThan(CHAMP_ENTRY);
      expect(band.triggerPrice).toBeGreaterThan(band.bandMinPrice);
      expect(band.triggerPrice).toBeLessThan(band.bandMaxPrice);
      expect(band.bandMaxPrice).toBeLessThan(CHAMP_SHORT_LIQ0);
      expect(band.triggerFracOfLiq).toBeGreaterThanOrEqual(0.28);
      expect(band.triggerFracOfLiq).toBeLessThanOrEqual(0.52);

      // Exact cross-module parity with evaluateSymmetricShortDefense (blindspot_guards.ts)
      const shortGuard = m.evaluateSymmetricShortDefense({
        entryPrice: CHAMP_ENTRY,
        currentSpot: CHAMP_ENTRY,
        pythSpot: CHAMP_ENTRY,
        collateralUsd: CHAMP_COLLATERAL,
        leverage: CHAMP_LEVERAGE,
        currentHourlyFundingRate: 0,
        hoursHeld: 0,
        hoursToExpiry: 168,
        positionSaltHash: saltStr,
        mmr: CHAMP_MMR,
      });
      expect(band.triggerFracOfLiq).toBeCloseTo(shortGuard.triggerFracOfLiq, 12);
      expect(band.triggerPrice).toBeCloseTo(shortGuard.baseEscapeTriggerPrice, 10);
      expect(band.bandMinPrice).toBeCloseTo(shortGuard.escapeBandMinPrice, 10);
      expect(band.bandMaxPrice).toBeCloseTo(shortGuard.escapeBandMaxPrice, 10);

      // Uniform spread across 4,000 sequential integer salts (no upside stop cluster)
      const n = 4_000;
      const fracs: number[] = [];
      const quartileCounts = [0, 0, 0, 0];
      for (let i = 0; i < n; i++) {
        const res = m.computeRandomizedEscapeBand({
          entryPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_SHORT_LIQ0,
          positionSaltHash: i,
          side: "short",
        });
        expect(res.triggerPrice).toBeGreaterThan(CHAMP_ENTRY);
        expect(res.triggerPrice).toBeLessThan(CHAMP_SHORT_LIQ0);
        fracs.push(res.triggerFracOfLiq);
        const qIdx = Math.min(3, Math.floor(((res.triggerFracOfLiq - 0.28) / 0.24) * 4));
        quartileCounts[qIdx]++;
      }
      const mean = fracs.reduce((s, x) => s + x, 0) / n;
      expect(mean).toBeCloseTo(0.4, 2);
      for (const count of quartileCounts) {
        expect(count / n).toBeGreaterThan(0.22);
        expect(count / n).toBeLessThan(0.28);
      }

      // Rejects liqPrice <= entryPrice for short
      expect(() =>
        m.computeRandomizedEscapeBand({
          entryPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_LIQ0,
          positionSaltHash: 42,
          side: "short",
        }),
      ).toThrow(RangeError);
    });

    it("Module 1B (short): blocks upside single-venue spoof wicks, slices 2-slot upside breaches with snap-down abort, and fires immediate flatten on positive BTC/SOL surges", () => {
      // 1. Price below upside trigger -> hold
      const calm = m.evaluateCrossAssetEscape({
        spotSol: 61.8,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 61.81,
        btcReturn2s: 0.001,
        solVelocity5sPct: 0.3,
        consecutiveSlotsBelow: 0,
        side: "short",
      });
      expect(calm.action).toBe("hold");
      expect(calm.slices).toEqual([]);
      expect(calm.reason).toBe("spot_below_trigger");

      // 2. Single-venue upside Phoenix stop-hunt wick: Phoenix spikes to $63.50 while Pyth stays $61.50!
      const spoofWick = m.evaluateCrossAssetEscape({
        spotSol: 63.5,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 61.5,
        btcReturn2s: 0.0005,
        solVelocity5sPct: 0.2,
        consecutiveSlotsBelow: 3,
        side: "short",
      });
      expect(spoofWick.dualOracleConfirmed).toBe(false);
      expect(spoofWick.oracleDivergenceRatio).toBeGreaterThan(0.03);
      expect(spoofWick.action).toBe("hold");
      expect(spoofWick.reason).toBe("unconfirmed_single_venue_spoof_wick");

      // 3. Confirmed dual-oracle localized upside rally on slot 1 (even during a huge favorable BTC drop!) -> hold awaiting 2-slot dwell
      const oneSlotRally = m.evaluateCrossAssetEscape({
        spotSol: 62.8,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 62.72,
        btcReturn2s: -0.02, // Favorable crash for short must NOT trigger systemicCascade!
        solVelocity5sPct: -1.8,
        consecutiveSlotsBelow: 1,
        side: "short",
      });
      expect(oneSlotRally.dualOracleConfirmed).toBe(true);
      expect(oneSlotRally.systemicCascade).toBe(false);
      expect(oneSlotRally.dwellSatisfied).toBe(false);
      expect(oneSlotRally.action).toBe("hold");
      expect(oneSlotRally.reason).toBe("awaiting_dwell_slot_confirmation");

      // 4. Confirmed localized upside breach >= 2 slots -> sliced_twap [0.40, 0.35, 0.25] with snap-DOWN recovery abort
      const twoSlotRally = m.evaluateCrossAssetEscape({
        spotSol: 62.8,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 62.75,
        btcReturn2s: 0.002,
        solVelocity5sPct: 0.8,
        consecutiveSlotsBelow: 2,
        side: "short",
      });
      expect(twoSlotRally.action).toBe("sliced_twap");
      expect(twoSlotRally.slices).toEqual([0.4, 0.35, 0.25]);
      expect(twoSlotRally.abortRecoveryPrice).toBeCloseTo(CHAMP_SHORT_STATIC_ESC / 1.004, 8);
      expect(twoSlotRally.abortRecoveryPrice).toBeLessThan(CHAMP_SHORT_STATIC_ESC);
      expect(twoSlotRally.bypassedDwell).toBe(false);

      // 5. Genuine systemic positive BTC surge (+0.8% in 2s >= +0.6%) -> immediate full_flatten bypassing dwell!
      const btcSurge = m.evaluateCrossAssetEscape({
        spotSol: 62.85,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 62.1, // even if Pyth lags 1 slot
        btcReturn2s: 0.008,
        solVelocity5sPct: 0.9,
        consecutiveSlotsBelow: 1,
        side: "short",
      });
      expect(btcSurge.action).toBe("full_flatten");
      expect(btcSurge.slices).toEqual([1]);
      expect(btcSurge.systemicCascade).toBe(true);
      expect(btcSurge.bypassedDwell).toBe(true);

      // 6. Genuine SOL upward velocity squeeze (+1.8% in 5s >= +1.5%) -> immediate full_flatten!
      const solSurge = m.evaluateCrossAssetEscape({
        spotSol: 62.9,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 62.85,
        btcReturn2s: 0.002,
        solVelocity5sPct: 1.8,
        consecutiveSlotsBelow: 0,
        side: "short",
      });
      expect(solSurge.action).toBe("full_flatten");
      expect(solSurge.slices).toEqual([1]);
      expect(solSurge.bypassedDwell).toBe(true);

      // 7. Custom threshold accepted by magnitude (+abs(threshold)) regardless of sign
      const customNegThreshold = m.evaluateCrossAssetEscape({
        spotSol: 62.9,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 62.85,
        btcReturn2s: 0.008,
        solVelocity5sPct: 0.5,
        consecutiveSlotsBelow: 1,
        btcCascadeThreshold: -0.01, // abs = +0.01 -> +0.008 does NOT trigger cascade
        side: "short",
      });
      expect(customNegThreshold.systemicCascade).toBe(false);
      expect(customNegThreshold.action).toBe("hold");

      // 8. Hard safety ceiling breach forces immediate full_flatten even on slot 0
      const ceilingBreach = m.evaluateCrossAssetEscape({
        spotSol: 64.2,
        entryPrice: CHAMP_ENTRY,
        triggerPrice: CHAMP_SHORT_STATIC_ESC,
        pythSol: 62.0,
        btcReturn2s: 0,
        solVelocity5sPct: 0,
        consecutiveSlotsBelow: 0,
        hardSafetyFloorPrice: 64.1,
        side: "short",
      });
      expect(ceilingBreach.action).toBe("full_flatten");
      expect(ceilingBreach.reason).toBe("hard_safety_ceiling_breach");
      expect(ceilingBreach.bypassedDwell).toBe(true);
    });

    it("Module 2 (short): erodes ask depth on positive BTC spikes, applies zero BTC haircut on negative BTC drops, and mirrors long exactly", () => {
      // Negative BTC drop (-2.5%) is favorable for shorts -> ZERO BTC haircut on ask depth!
      const btcCrash = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: -0.025,
        bookCancelRate: 0,
        side: "short",
      });
      expect(btcCrash.effectiveDepthRetention).toBeCloseTo(0.65, 10);
      expect(btcCrash.shouldPreemptivelyDeleverage).toBe(false);
      expect(btcCrash.recommendedPreemptiveTrimFrac).toBe(0);
      expect(btcCrash.adverseMarkShockPct).toBeCloseTo(1.5, 10);

      // Positive BTC spike (+1.0% in 2s) erodes ask depth symmetrically to long's -1.0% bid erosion!
      const btcRally = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: 0.01,
        bookCancelRate: 0,
        side: "short",
      });
      const longMirror = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: -0.01,
        bookCancelRate: 0,
        side: "long",
      });
      expect(btcRally).toEqual(longMirror);
      expect(btcRally.effectiveDepthRetention).toBeCloseTo(0.65 * Math.exp(-140 * 0.0075), 10);
      expect(btcRally.shouldPreemptivelyDeleverage).toBe(true);
      expect(btcRally.adverseMarkShockPct).toBeCloseTo(1.8, 10);

      // Apex short-squeeze ask pull (+2.8% BTC + 95% ask cancels) hits 0.08 floor -> 12.5x impact & 100% trim
      const apexAskPull = m.computeLeadLagLiquidityHaircut({
        btcReturn2s: 0.028,
        bookCancelRate: 0.95,
        side: "short",
      });
      expect(apexAskPull.effectiveDepthRetention).toBeCloseTo(0.08, 10);
      expect(apexAskPull.impactMultiplierVsFullBook).toBeCloseTo(12.5, 10);
      expect(apexAskPull.recommendedPreemptiveTrimFrac).toBeCloseTo(1.0, 10);

      // Monotonicity across escalating positive BTC surges
      const surges = [0, 0.003, 0.006, 0.01, 0.02, 0.04];
      let prevRet = Infinity;
      let prevTrim = -1;
      for (const s of surges) {
        const res = m.computeLeadLagLiquidityHaircut({
          btcReturn2s: s,
          bookCancelRate: 0.25,
          side: "short",
        });
        expect(res.effectiveDepthRetention).toBeLessThanOrEqual(prevRet + 1e-12);
        expect(res.recommendedPreemptiveTrimFrac).toBeGreaterThanOrEqual(prevTrim - 1e-12);
        prevRet = res.effectiveDepthRetention;
        prevTrim = res.recommendedPreemptiveTrimFrac;
      }

      // End-to-end integration with sigmoid.ts::solveExitWidth on the ask book for a short position
      const shortBook: m.PhoenixPerpBook = {
        market: "SOL-PERP",
        symbol: "SOL-PERP",
        slot: 478730001,
        fetchedAtMs: 1_765_000_000_000,
        markPrice: CHAMP_ENTRY,
        indexPrice: CHAMP_ENTRY,
        fundingRateHourly: -0.0000125,
        maintenanceMarginRatio: CHAMP_MMR,
        initialMarginRatio: 1 / CHAMP_LEVERAGE,
        takerFeeBps: 5,
        bids: [{ price: CHAMP_ENTRY - 0.05, size: 5_000 }],
        asks: [
          { price: CHAMP_ENTRY + 0.05, size: 2_000 },
          { price: CHAMP_ENTRY + 0.2, size: 4_000 },
          { price: CHAMP_ENTRY + 0.5, size: 8_000 },
        ],
        freshness: "fresh",
      };
      const exitShort = m.solveExitWidth(
        shortBook,
        "short",
        CHAMP_SIZE_SOL,
        CHAMP_ENTRY,
        CHAMP_COLLATERAL,
        0.02,
        [
          {
            depthRetention: btcRally.effectiveDepthRetention,
            adverseMarkShockPct: btcRally.adverseMarkShockPct,
          },
        ],
      );
      expect(exitShort.naiveLiqPrice).toBeCloseTo(CHAMP_SHORT_LIQ0, 6);
      expect(exitShort.scenarios[0].survives).toBe(true);
      expect(exitShort.recommendedReduceQty).not.toBeNull();
    });

    it("Module 3B (short): pulls short effectiveLiqPrice downward on SVB USDC depeg while preserving contagion caps and headroom loss", () => {
      const svbShort = m.evaluateCopulaContagionAndDepeg({
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        markPrice: CHAMP_ENTRY,
        mmr: CHAMP_MMR,
        usdcPriceUsd: 0.88,
        usdcConfUsd: 0,
        estimatedTailDepLambdaL: 0.933,
        rollingSolVolAnnual: 1.4,
        baseLeverage: CHAMP_LEVERAGE,
        side: "short",
      });
      const expectedNomLiq = (CHAMP_NOTIONAL + CHAMP_COLLATERAL) / (CHAMP_SIZE_SOL * (1 + CHAMP_MMR));
      const expectedEffLiq = (CHAMP_NOTIONAL + 5_280) / (CHAMP_SIZE_SOL * (1 + CHAMP_MMR));
      expect(svbShort.effectiveCollateralUsd).toBeCloseTo(5_280, 6);
      expect(svbShort.nominalLiqPrice).toBeCloseTo(expectedNomLiq, 8);
      expect(svbShort.effectiveLiqPrice).toBeCloseTo(expectedEffLiq, 8);
      // Depeg pulls short liquidation DOWNWARD toward entry/mark!
      expect(svbShort.effectiveLiqPrice).toBeLessThan(svbShort.nominalLiqPrice);
      expect(svbShort.headroomLossPct).toBeCloseTo(16.216, 2);
      expect(svbShort.liqShiftPctOfMark).toBeGreaterThan(0.9);
      expect(svbShort.shieldGrossUpFactor).toBeCloseTo(1 / 0.88, 8);
      expect(svbShort.emergencyDepegUnwind).toBe(true);
      expect(svbShort.contagionLeverageCap).toBe(6);
      expect(svbShort.contagionRegimeTriggered).toBe(true);

      // Calm short regime: no depeg haircut, 13x preserved
      const calmShort = m.evaluateCopulaContagionAndDepeg({
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        markPrice: CHAMP_ENTRY,
        usdcPriceUsd: 1.002,
        usdcConfUsd: 0.0005,
        estimatedTailDepLambdaL: 0.25,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
        side: "short",
      });
      expect(calmShort.effectiveLiqPrice).toBeCloseTo(calmShort.nominalLiqPrice, 10);
      expect(calmShort.headroomLossPct).toBe(0);
      expect(calmShort.liqShiftPctOfMark).toBe(0);
      expect(calmShort.contagionLeverageCap).toBe(13);
    });

    it("Module 4 (short): builds split-strike OTM $PREDICT YES ceiling ladder (usdcToYes), saves curve cost, enforces starvation/thin-pool 5x fallback, and matches blindspot_guards", () => {
      const ladder = m.buildLadderedOtmShield({
        spotPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_SHORT_LIQ0,
        collateralUsd: CHAMP_COLLATERAL,
        side: "short",
      });

      expect(ladder.side).toBe("short");
      expect(ladder.direction).toBe("usdcToYes");
      expect(ladder.legs[0].direction).toBe("usdcToYes");
      expect(ladder.legs[1].direction).toBe("usdcToYes");

      // Center strike and both split legs lie strictly ABOVE entry/spot & straddle upside corridor
      const expectedCenter = CHAMP_ENTRY + 1.32 * (CHAMP_SHORT_LIQ0 - CHAMP_ENTRY);
      expect(ladder.centerStrikePrice).toBeCloseTo(expectedCenter, 8);
      expect(ladder.legs[0].strikePrice).toBeCloseTo(expectedCenter * 0.985, 8);
      expect(ladder.legs[1].strikePrice).toBeCloseTo(expectedCenter * 1.015, 8);
      expect(ladder.legs[0].strikePrice).toBeGreaterThanOrEqual(CHAMP_ENTRY);
      expect(ladder.legs[1].strikePrice).toBeGreaterThan(ladder.legs[0].strikePrice);
      expect(ladder.pinRiskSmoothingWidthUsd).toBeCloseTo(
        ladder.legs[1].strikePrice - ladder.legs[0].strikePrice,
        10,
      );
      expect(ladder.pinRiskSmoothingWidthUsd).toBeGreaterThan(1.9);

      // Pricing matches Black-Scholes binary call (YES) and complete-set identity pYes + pNo == 1
      for (const leg of ladder.legs) {
        const expectedBsYes = m.digitalCallFairPriceBs(
          CHAMP_ENTRY,
          leg.strikePrice,
          0.82,
          7 / 365,
        );
        expect(leg.fairBsPrice).toBeCloseTo(expectedBsYes, 12);
        expect(leg.liveOptionPrice).toBeCloseTo(expectedBsYes, 12);
        expect(leg.liveYesPrice).toBeCloseTo(expectedBsYes, 12);
        expect(leg.liveYesPrice + leg.liveNoPrice).toBeCloseTo(1, 12);
        expect(leg.postSwapYesPrice).toBeGreaterThan(leg.liveYesPrice);
        expect(leg.postSwapYesPrice + leg.postSwapNoPrice).toBeCloseTo(1, 12);
      }
      expect(ladder.legs[0].fairBsPrice).toBeGreaterThan(ladder.legs[1].fairBsPrice);

      // Cheaper than single-strike due to halved per-pool pm-AMM curve impact
      expect(ladder.ladderedCostUsd).toBeLessThan(ladder.singleStrikeCostUsd);
      expect(ladder.costSavingsUsd).toBeGreaterThan(0);
      expect(ladder.costSavingsPct).toBeGreaterThan(1.0);
      expect(ladder.maxSingleStrikeCliffUsd).toBeCloseTo(1_470, 6);

      // Calm deep pool clears both starvation gates
      expect(ladder.starvationTriggered).toBe(false);
      expect(ladder.fallbackMaxLeverage).toBeNull();
      expect(ladder.legs[0].orderToLRatio).toBeLessThanOrEqual(0.01);
      expect(ladder.legs[1].orderToLRatio).toBeLessThanOrEqual(0.01);
      expect(ladder.legs[0].guardrail.allowed).toBe(true);
      expect(ladder.legs[1].guardrail.allowed).toBe(true);

      // Exact cross-module parity with evaluateSymmetricShortDefense (blindspot_guards.ts)
      const shortGuard = m.evaluateSymmetricShortDefense({
        entryPrice: CHAMP_ENTRY,
        currentSpot: CHAMP_ENTRY,
        pythSpot: CHAMP_ENTRY,
        collateralUsd: CHAMP_COLLATERAL,
        leverage: CHAMP_LEVERAGE,
        currentHourlyFundingRate: 0,
        hoursHeld: 0,
        hoursToExpiry: 168,
        positionSaltHash: "parity-check",
        mmr: CHAMP_MMR,
      });
      expect(ladder.centerStrikePrice).toBeCloseTo(shortGuard.centerYesStrikePrice, 8);
      expect(ladder.ladderedCostUsd).toBeCloseTo(shortGuard.ladderedYesCostUsd, 8);
      expect(ladder.singleStrikeCostUsd).toBeCloseTo(shortGuard.singleStrikeYesCostUsd, 8);

      // Price starvation attack on YES pools (cartel pre-buys YES to 2.5x fair BS!) -> 5x fallback
      const priceStarved = m.buildLadderedOtmShield({
        spotPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_SHORT_LIQ0,
        collateralUsd: CHAMP_COLLATERAL,
        liveYesPrices: [0.65, 0.55],
        side: "short",
      });
      expect(priceStarved.starvationTriggered).toBe(true);
      expect(priceStarved.fallbackMaxLeverage).toBe(5);
      expect(priceStarved.legs[0].starved).toBe(true);
      expect(priceStarved.legs[0].starvationReasons).toContain(
        "live_yes_price_exceeds_fair_bs_multiple",
      );

      // Thin-pool depth violation (L = 15,000 => order/L > 0.01) -> 5x fallback
      const thinPool = m.buildLadderedOtmShield({
        spotPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_SHORT_LIQ0,
        collateralUsd: CHAMP_COLLATERAL,
        poolLiquidityL: 15_000,
        side: "short",
      });
      expect(thinPool.starvationTriggered).toBe(true);
      expect(thinPool.fallbackMaxLeverage).toBe(5);
      expect(thinPool.legs[0].orderToLRatio).toBeGreaterThan(0.01);
      expect(thinPool.legs[0].starvationReasons).toContain(
        "leg_order_to_L_ratio_exceeds_limit",
      );

      // Long default keeps direction = "usdcToNo" and rejects mismatched liveYesPrices/liveNoPrices
      const longDefault = m.buildLadderedOtmShield({
        spotPrice: CHAMP_ENTRY,
        liqPrice: CHAMP_LIQ0,
        collateralUsd: CHAMP_COLLATERAL,
      });
      expect(longDefault.side).toBe("long");
      expect(longDefault.direction).toBe("usdcToNo");
      expect(() =>
        m.buildLadderedOtmShield({
          spotPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_SHORT_LIQ0,
          collateralUsd: CHAMP_COLLATERAL,
          liveNoPrices: [0.25, 0.2],
          side: "short",
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.buildLadderedOtmShield({
          spotPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_LIQ0,
          collateralUsd: CHAMP_COLLATERAL,
          liveYesPrices: [0.25, 0.2],
          side: "long",
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.buildLadderedOtmShield({
          spotPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_LIQ0, // liq < spot invalid for short
          collateralUsd: CHAMP_COLLATERAL,
          side: "short",
        }),
      ).toThrow(RangeError);
    });

    it("Module 5 (short): drains short collateral on negative funding, drags liveLiqPrice & anchoredEscapePrice downward, and credits zero-drain on positive funding", () => {
      const baseRate = 0.0000125; // 10.95% APR

      // -1x negative funding (168h): short pays $163.80 (2.73% bleed) -> ok
      const r1x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
        side: "short",
      });
      expect(r1x.accruedFundingUsd).toBeCloseTo(163.8, 2);
      expect(r1x.projectedTotalBleedPct).toBeCloseTo(0.0273, 4);
      expect(r1x.liveLiqPrice).toBeCloseTo(
        CHAMP_SHORT_LIQ0 - 163.8 / (CHAMP_SIZE_SOL * (1 + CHAMP_MMR)),
        6,
      );
      expect(r1x.liveLiqPrice).toBeLessThan(CHAMP_SHORT_LIQ0);
      expect(r1x.annualizedFundingApr).toBeCloseTo(0.1095, 4);
      expect(r1x.action).toBe("ok");
      expect(r1x.anchoredEscapePrice).toBeLessThan(r1x.liveLiqPrice);

      // -10x negative funding (168h): $1,638 bleed (27.3%) -> deleverage_50, anchored escape dragged DOWN
      const r10x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -10 * baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
        side: "short",
      });
      expect(r10x.accruedFundingUsd).toBeCloseTo(1_638, 2);
      expect(r10x.action).toBe("deleverage_50");
      expect(r10x.anchoredEscapePrice).toBeCloseTo(
        r10x.liveLiqPrice - 0.55 * (CHAMP_SHORT_LIQ0 - CHAMP_ENTRY),
        6,
      );
      expect(r10x.anchoredEscapePrice).toBeLessThan(CHAMP_SHORT_STATIC_ESC);

      // -20x negative squeeze (168h): liveLiqPrice plunges THROUGH static upside escape -> unwind_100,
      // while anchoredEscapePrice stays safely BELOW liveLiqPrice!
      const r20x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -20 * baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
        side: "short",
      });
      expect(r20x.accruedFundingUsd).toBeCloseTo(3_276, 2);
      expect(r20x.liveLiqPrice).toBeLessThan(CHAMP_SHORT_STATIC_ESC);
      expect(r20x.anchoredEscapePrice).toBeLessThan(r20x.liveLiqPrice - 1.88);
      expect(r20x.action).toBe("unwind_100");

      // -30x extreme negative squeeze (168h): liveLiqPrice pulled BELOW entry!
      const r30x = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -30 * baseRate,
        hoursHeld: 168,
        hoursToExpiry: 0,
        side: "short",
      });
      expect(r30x.liveLiqPrice).toBeLessThan(CHAMP_ENTRY);
      expect(r30x.anchoredEscapePrice).toBeLessThan(r30x.liveLiqPrice);
      expect(r30x.action).toBe("unwind_100");

      // Sustained negative funding APR (-175.2% => short pays +175.2% APR for >= 3h) -> deleverage_50
      const sustainedNeg = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -0.0002,
        hoursHeld: 4,
        hoursToExpiry: 6,
        sustainedHighAprHours: 3,
        side: "short",
      });
      expect(sustainedNeg.annualizedFundingApr).toBeGreaterThan(1.2);
      expect(sustainedNeg.action).toBe("deleverage_50");
      expect(sustainedNeg.reason).toBe("sustained_high_funding_apr");

      // Positive funding (+0.0002/h, longs pay shorts!): earned credit, ZERO bleed, liveLiqPrice unchanged
      const positiveFundingCredit = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: 0.0002,
        hoursHeld: 48,
        hoursToExpiry: 120,
        sustainedHighAprHours: 10,
        side: "short",
      });
      expect(positiveFundingCredit.accruedFundingUsd).toBeLessThan(0);
      expect(positiveFundingCredit.accruedBleedPct).toBe(0);
      expect(positiveFundingCredit.projectedTotalBleedPct).toBe(0);
      expect(positiveFundingCredit.liveLiqPrice).toBe(CHAMP_SHORT_LIQ0);
      expect(positiveFundingCredit.annualizedFundingApr).toBeLessThan(0);
      expect(positiveFundingCredit.action).toBe("ok");

      // Universal short anti-collision invariant across 0x..50x negative funding rates
      const minGap = 0.55 * (CHAMP_SHORT_LIQ0 - CHAMP_ENTRY);
      for (let mult = 0; mult <= 50; mult++) {
        const res = m.evaluateFundingSqueezeGuard({
          entryPrice: CHAMP_ENTRY,
          initialLiqPrice: CHAMP_SHORT_LIQ0,
          baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
          collateralUsd: CHAMP_COLLATERAL,
          sizeSol: CHAMP_SIZE_SOL,
          currentHourlyFundingRate: -mult * 0.0000125,
          hoursHeld: 120,
          hoursToExpiry: 48,
          side: "short",
        });
        expect(res.anchoredEscapePrice).toBeLessThanOrEqual(res.liveLiqPrice - minGap + 1e-10);
        expect(res.anchoredEscapePrice).toBeLessThan(res.liveLiqPrice);
      }

      // Rejects initialLiqPrice <= entryPrice for short
      expect(() =>
        m.evaluateFundingSqueezeGuard({
          entryPrice: CHAMP_ENTRY,
          initialLiqPrice: CHAMP_LIQ0,
          baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
          collateralUsd: CHAMP_COLLATERAL,
          sizeSol: CHAMP_SIZE_SOL,
          currentHourlyFundingRate: -0.0001,
          hoursHeld: 10,
          hoursToExpiry: 10,
          side: "short",
        }),
      ).toThrow(RangeError);

      // Direct static-escape collision check when bleed < unwindBleedPct
      const staticCollision = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_LIQ0 - 0.5, // tight static trigger near short liq
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -10 * baseRate, // 168h => liveLiq drops ~$1.27 through static trigger
        hoursHeld: 168,
        hoursToExpiry: 0,
        unwindBleedPct: 0.5,
        side: "short",
      });
      expect(staticCollision.liveLiqPrice).toBeLessThanOrEqual(CHAMP_SHORT_LIQ0 - 0.5);
      expect(staticCollision.action).toBe("unwind_100");
      expect(staticCollision.reason).toBe("funding_drift_collided_with_static_escape");
      expect(staticCollision.anchoredEscapePrice).toBeLessThan(staticCollision.liveLiqPrice);

      // Extreme negative funding drain stays strictly finite and >= 0 (never negative price)
      const extremeDrain = m.evaluateFundingSqueezeGuard({
        entryPrice: CHAMP_ENTRY,
        initialLiqPrice: CHAMP_SHORT_LIQ0,
        baseEscapePrice: CHAMP_SHORT_STATIC_ESC,
        collateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        currentHourlyFundingRate: -0.05,
        hoursHeld: 168,
        hoursToExpiry: 0,
        side: "short",
      });
      expect(Number.isFinite(extremeDrain.liveLiqPrice)).toBe(true);
      expect(extremeDrain.liveLiqPrice).toBeGreaterThanOrEqual(0);
      expect(extremeDrain.anchoredEscapePrice).toBeGreaterThanOrEqual(0);
    });

    it("Module 7 (short): couples sub-threshold negative funding + depeg, catches SOL-led upside squeeze cliffs, and preserves calm spoof rejection & TWAP", () => {
      // Sub-threshold negative funding + stealth USDC depeg + Pyth conf -> preemptive_trim 50%
      const compound = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL - 510,
        accruedFundingUsd: 510,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: CHAMP_ENTRY,
        pythSol: CHAMP_ENTRY,
        baseTriggerPrice: CHAMP_SHORT_STATIC_ESC,
        btcReturn2s: 0,
        solVelocity5sPct: 0,
        bookCancelRate: 0.05,
        consecutiveSlotsBelow: 0,
        usdcPriceUsd: 0.987,
        usdcConfUsd: 0.004,
        currentHourlyFundingRate: -10.9 * 0.0000125,
        hoursHeld: 48,
        hoursToExpiry: 24,
        estimatedTailDepLambdaL: 0.78,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
        side: "short",
      });
      expect(compound.coupledLiqPrice).toBeLessThan(CHAMP_SHORT_LIQ0 - 0.45);
      expect(compound.coupledEscapePrice).toBeLessThan(CHAMP_SHORT_STATIC_ESC);
      expect(compound.hardSafetyFloorPrice).not.toBeNull();
      expect(compound.hardSafetyFloorPrice!).toBeLessThan(compound.coupledLiqPrice);
      expect(compound.action).toBe("preemptive_trim");
      expect(compound.trimFraction).toBe(0.5);

      // SOL-led upside squeeze cliff (+2.1% SOL 5s velocity, 65% ask cancels) -> full_flatten
      const solLedSqueeze = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: CHAMP_ENTRY * 1.018,
        pythSol: CHAMP_ENTRY * 1.017,
        baseTriggerPrice: CHAMP_SHORT_STATIC_ESC,
        btcReturn2s: 0.0035,
        solVelocity5sPct: 2.1,
        bookCancelRate: 0.65,
        consecutiveSlotsBelow: 1,
        usdcPriceUsd: 1.0,
        usdcConfUsd: 0.0005,
        currentHourlyFundingRate: -0.0000125,
        hoursHeld: 2,
        hoursToExpiry: 166,
        estimatedTailDepLambdaL: 0.85,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
        wideLeakSweepFrac: 0.25,
        side: "short",
      });
      expect(solLedSqueeze.coupledDepthRetention).toBeLessThanOrEqual(0.22);
      expect(solLedSqueeze.action).toBe("full_flatten");
      expect(solLedSqueeze.trimFraction).toBe(1);

      // Calm single-venue upside spoof wick -> hold
      const upsideSpoof = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: 63.1,
        pythSol: 61.55,
        baseTriggerPrice: CHAMP_SHORT_STATIC_ESC,
        btcReturn2s: 0.0005,
        solVelocity5sPct: 0.4,
        bookCancelRate: 0.1,
        consecutiveSlotsBelow: 2,
        usdcPriceUsd: 1.0,
        usdcConfUsd: 0.0003,
        currentHourlyFundingRate: -0.0000125,
        hoursHeld: 4,
        hoursToExpiry: 164,
        estimatedTailDepLambdaL: 0.4,
        rollingSolVolAnnual: 0.78,
        baseLeverage: CHAMP_LEVERAGE,
        side: "short",
      });
      expect(upsideSpoof.action).toBe("hold");

      // Confirmed 2-slot calm localized upside breach -> abortable 3-slice TWAP
      const calmUpsideBreach = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: 62.8,
        pythSol: 62.74,
        baseTriggerPrice: CHAMP_SHORT_STATIC_ESC,
        btcReturn2s: 0.001,
        solVelocity5sPct: 0.6,
        bookCancelRate: 0.1,
        consecutiveSlotsBelow: 2,
        usdcPriceUsd: 1.0,
        usdcConfUsd: 0.0003,
        currentHourlyFundingRate: -0.0000125,
        hoursHeld: 4,
        hoursToExpiry: 164,
        estimatedTailDepLambdaL: 0.4,
        rollingSolVolAnnual: 0.78,
        baseLeverage: CHAMP_LEVERAGE,
        side: "short",
      });
      expect(calmUpsideBreach.action).toBe("sliced_twap");
      expect(calmUpsideBreach.slices).toEqual([0.4, 0.35, 0.25]);
      expect(calmUpsideBreach.abortRecoveryPrice).toBeLessThan(calmUpsideBreach.coupledEscapePrice);

      // Short Post-Trim Self-Liquidation Barrier: +2.6% rally + 65% ask cancels escalates partial trim to full_flatten
      const shortSelfLiq = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL - 150,
        accruedFundingUsd: 150,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: CHAMP_ENTRY * 1.026,
        pythSol: CHAMP_ENTRY * 1.025,
        baseTriggerPrice: CHAMP_ENTRY * 1.03,
        btcReturn2s: 0.002,
        solVelocity5sPct: 1.1,
        bookCancelRate: 0.65,
        consecutiveSlotsBelow: 0,
        usdcPriceUsd: 0.995,
        usdcConfUsd: 0.001,
        currentHourlyFundingRate: -0.0000125,
        hoursHeld: 12,
        hoursToExpiry: 156,
        estimatedTailDepLambdaL: 0.8,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
        side: "short",
      });
      expect(shortSelfLiq.action).toBe("full_flatten");
      expect(shortSelfLiq.trimFraction).toBe(1);
      expect(shortSelfLiq.preemptiveTriggered).toBe(true);

      // Short positive basis inversion (+200 bps Phoenix premium under funding stress + compressed headroom) -> full_flatten
      const shortBasisInversion = m.evaluateUnifiedCartelDefense({
        initialCollateralUsd: CHAMP_COLLATERAL,
        nominalCollateralUsd: CHAMP_COLLATERAL - 600,
        accruedFundingUsd: 600,
        sizeSol: CHAMP_SIZE_SOL,
        entryPrice: CHAMP_ENTRY,
        spotSol: 62.9,
        pythSol: 61.6,
        baseTriggerPrice: 63.2,
        btcReturn2s: 0,
        solVelocity5sPct: 0,
        bookCancelRate: 0.1,
        consecutiveSlotsBelow: 1,
        usdcPriceUsd: 0.998,
        usdcConfUsd: 0.0005,
        currentHourlyFundingRate: -0.0001,
        hoursHeld: 12,
        hoursToExpiry: 24,
        estimatedTailDepLambdaL: 0.5,
        rollingSolVolAnnual: 0.82,
        baseLeverage: CHAMP_LEVERAGE,
        markIndexBasisBps: 200,
        side: "short",
      });
      expect(shortBasisInversion.action).toBe("full_flatten");
      expect(shortBasisInversion.reason).toBe("coupled_basis_inversion_headroom_unwind");
    });

    it("rejects invalid side values with RangeError across all side-aware modules", () => {
      const badSide = "sideways" as unknown as "long";

      expect(() =>
        m.computeRandomizedEscapeBand({
          entryPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_LIQ0,
          positionSaltHash: 1,
          side: badSide,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateCrossAssetEscape({
          spotSol: CHAMP_ENTRY,
          entryPrice: CHAMP_ENTRY,
          triggerPrice: CHAMP_STATIC_ESC,
          pythSol: CHAMP_ENTRY,
          btcReturn2s: 0,
          solVelocity5sPct: 0,
          consecutiveSlotsBelow: 0,
          side: badSide,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeLeadLagLiquidityHaircut({
          btcReturn2s: 0,
          bookCancelRate: 0,
          side: badSide,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateCopulaContagionAndDepeg({
          collateralUsd: CHAMP_COLLATERAL,
          sizeSol: CHAMP_SIZE_SOL,
          entryPrice: CHAMP_ENTRY,
          markPrice: CHAMP_ENTRY,
          usdcPriceUsd: 1,
          estimatedTailDepLambdaL: 0.5,
          rollingSolVolAnnual: 0.8,
          baseLeverage: 10,
          side: badSide,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.buildLadderedOtmShield({
          spotPrice: CHAMP_ENTRY,
          liqPrice: CHAMP_LIQ0,
          collateralUsd: CHAMP_COLLATERAL,
          side: badSide,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateFundingSqueezeGuard({
          entryPrice: CHAMP_ENTRY,
          initialLiqPrice: CHAMP_LIQ0,
          baseEscapePrice: CHAMP_STATIC_ESC,
          collateralUsd: CHAMP_COLLATERAL,
          sizeSol: CHAMP_SIZE_SOL,
          currentHourlyFundingRate: 0,
          hoursHeld: 1,
          hoursToExpiry: 10,
          side: badSide,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateUnifiedCartelDefense({
          initialCollateralUsd: CHAMP_COLLATERAL,
          nominalCollateralUsd: CHAMP_COLLATERAL,
          sizeSol: CHAMP_SIZE_SOL,
          entryPrice: CHAMP_ENTRY,
          spotSol: CHAMP_ENTRY,
          pythSol: CHAMP_ENTRY,
          baseTriggerPrice: CHAMP_STATIC_ESC,
          btcReturn2s: 0,
          solVelocity5sPct: 0,
          bookCancelRate: 0,
          consecutiveSlotsBelow: 0,
          usdcPriceUsd: 1,
          currentHourlyFundingRate: 0,
          hoursHeld: 0,
          hoursToExpiry: 10,
          estimatedTailDepLambdaL: 0.5,
          rollingSolVolAnnual: 0.8,
          baseLeverage: 13,
          side: badSide,
        }),
      ).toThrow(RangeError);
    });
  });
});

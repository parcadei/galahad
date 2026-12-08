import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as m from "../src/index.js";

const testDir = dirname(fileURLToPath(import.meta.url));

describe("Galahad v4 Blind-Spot Counter-Defenses (blindspot_guards.ts)", () => {
  it("contains zero Math.random() calls in blindspot_guards.ts", () => {
    const src = readFileSync(
      resolve(testDir, "../src/blindspot_guards.ts"),
      "utf-8",
    );
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(codeOnly).not.toMatch(/Math\s*\.\s*random/);
  });

  describe("Guard 1 (B1): computeFleetCapacityAndStagger", () => {
    const CRASH_BOOK_SOL = 11_481.4; // 35% of 32,804 SOL live Phoenix book
    const VAULT_SOL = 1_268.91; // $78k / $61.47

    it("enforces hard 35% protocol OI cap and monotonically throttles leverage (13x -> 8x -> 5x -> 3x)", () => {
      const calm = m.computeFleetCapacityAndStagger({
        bookTrustedBidDepthSol: CRASH_BOOK_SOL,
        totalGalahadFleetOiSol: 1_500, // 13.1% crowding
        singleVaultSizeSol: VAULT_SOL,
        vaultHeadroomRatio: 2.0,
        vaultSaltHash: "vault-001",
      });
      expect(calm.safeProtocolOiCapSol).toBeCloseTo(CRASH_BOOK_SOL * 0.35, 6);
      expect(calm.admitNewVault).toBe(true);
      expect(calm.recommendedLeverageCap).toBe(13);

      // Exactly at crowding checkpoints: 0.20 -> 13, 0.35 -> 8, 0.60 -> 5, 1.00 -> 3, 2.00 -> 3
      const checkpoints: Array<[number, number]> = [
        [0.10, 13],
        [0.20, 13],
        [0.35, 8],
        [0.60, 5],
        [1.00, 3],
        [2.50, 3],
      ];
      let prevCap = Infinity;
      for (const [ratio, expectedCap] of checkpoints) {
        const res = m.computeFleetCapacityAndStagger({
          bookTrustedBidDepthSol: 10_000,
          totalGalahadFleetOiSol: 10_000 * ratio,
          singleVaultSizeSol: 500,
          vaultHeadroomRatio: 1.5,
          vaultSaltHash: 42,
        });
        expect(res.recommendedLeverageCap).toBeCloseTo(expectedCap, 9);
        expect(res.recommendedLeverageCap).toBeLessThanOrEqual(prevCap);
        prevCap = res.recommendedLeverageCap;
      }

      // Over 35% cap denies admission
      const denied = m.computeFleetCapacityAndStagger({
        bookTrustedBidDepthSol: CRASH_BOOK_SOL,
        totalGalahadFleetOiSol: 3_500,
        singleVaultSizeSol: VAULT_SOL, // 4,768.9 > 4,018.5
        vaultHeadroomRatio: 2.1,
        vaultSaltHash: "vault-004",
      });
      expect(denied.admitNewVault).toBe(false);
      expect(denied.reason).toBe("fleet_oi_exceeds_safe_protocol_cap");
    });

    it("risk-ranks exit slots: urgent vaults (<= 1.35) get slot 0, cushioned vaults (> 1.8) spread across 1..maxStaggerSlots", () => {
      for (let i = 0; i < 50; i++) {
        const urgent = m.computeFleetCapacityAndStagger({
          bookTrustedBidDepthSol: CRASH_BOOK_SOL,
          totalGalahadFleetOiSol: 2_000,
          singleVaultSizeSol: VAULT_SOL,
          vaultHeadroomRatio: 1.1 + (i % 5) * 0.05, // <= 1.30
          vaultSaltHash: `urgent-${i}`,
        });
        expect(urgent.assignedExitSlotOffset).toBe(0);
        expect(urgent.assignedSlotDelayMs).toBe(0);
        expect(urgent.priorityTier).toBe("urgent_slot_0");
      }

      const slotCounts = new Map<number, number>();
      for (let i = 0; i < 600; i++) {
        const cushioned = m.computeFleetCapacityAndStagger({
          bookTrustedBidDepthSol: CRASH_BOOK_SOL,
          totalGalahadFleetOiSol: 2_000,
          singleVaultSizeSol: VAULT_SOL,
          vaultHeadroomRatio: 2.1,
          vaultSaltHash: i,
          maxStaggerSlots: 6,
        });
        expect(cushioned.assignedExitSlotOffset).toBeGreaterThanOrEqual(1);
        expect(cushioned.assignedExitSlotOffset).toBeLessThanOrEqual(6);
        expect(cushioned.priorityTier).toBe("cushioned_full_stagger");
        slotCounts.set(
          cushioned.assignedExitSlotOffset,
          (slotCounts.get(cushioned.assignedExitSlotOffset) ?? 0) + 1,
        );
      }
      // Every slot 1..6 must receive ~100 vaults (well-balanced spread, no single-slot pile-up)
      for (let s = 1; s <= 6; s++) {
        const c = slotCounts.get(s) ?? 0;
        expect(c).toBeGreaterThan(60);
        expect(c).toBeLessThan(140);
      }
    });

    it("rejects invalid domain inputs with RangeError", () => {
      expect(() =>
        m.computeFleetCapacityAndStagger({
          bookTrustedBidDepthSol: 0,
          totalGalahadFleetOiSol: 100,
          singleVaultSizeSol: 10,
          vaultHeadroomRatio: 1.5,
          vaultSaltHash: 1,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeFleetCapacityAndStagger({
          bookTrustedBidDepthSol: 1000,
          totalGalahadFleetOiSol: -1,
          singleVaultSizeSol: 10,
          vaultHeadroomRatio: 1.5,
          vaultSaltHash: 1,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.computeFleetCapacityAndStagger({
          bookTrustedBidDepthSol: 1000,
          totalGalahadFleetOiSol: 100,
          singleVaultSizeSol: 10,
          vaultHeadroomRatio: 1.5,
          vaultSaltHash: 1,
          maxStaggerSlots: 0,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("Guard 2 (B2): evaluateSymmetricShortDefense", () => {
    it("computes exact asymmetric short liquidation price, upside minimax Escape band, and cheaper 50/50 OTM YES ladder", () => {
      const res = m.evaluateSymmetricShortDefense({
        entryPrice: 143.66,
        currentSpot: 144.0,
        pythSpot: 144.0,
        collateralUsd: 6_000,
        leverage: 12,
        currentHourlyFundingRate: 0.0000125, // positive funding credits shorts
        hoursHeld: 24,
        hoursToExpiry: 144,
        positionSaltHash: "short-2025-03-02",
      });

      const expectedLiq0 = (143.66 * (1 + 1 / 12)) / (1 + 0.02);
      expect(res.initialShortLiqPrice).toBeCloseTo(expectedLiq0, 8);
      // Positive funding => zero bleed => live liq == initial liq
      expect(res.liveShortLiqPrice).toBeCloseTo(expectedLiq0, 8);
      expect(res.accruedBleedPct).toBe(0);
      expect(res.action).toBe("hold");

      // Upside minimax band strictly between entry and short liq
      expect(res.triggerFracOfLiq).toBeGreaterThanOrEqual(0.28);
      expect(res.triggerFracOfLiq).toBeLessThanOrEqual(0.52);
      expect(res.baseEscapeTriggerPrice).toBeGreaterThan(143.66);
      expect(res.baseEscapeTriggerPrice).toBeLessThan(expectedLiq0);

      // OTM YES ladder strikes centered at entry + 1.32*(P_liq - entry) and split +-1.5%
      const expectedCenter = 143.66 + 1.32 * (expectedLiq0 - 143.66);
      expect(res.centerYesStrikePrice).toBeCloseTo(expectedCenter, 6);
      expect(res.yesShieldLegs[0].strikePrice).toBeCloseTo(expectedCenter * 0.985, 6);
      expect(res.yesShieldLegs[1].strikePrice).toBeCloseTo(expectedCenter * 1.015, 6);
      expect(res.yesShieldLegs[0].fairYesBsPrice).toBeGreaterThan(res.yesShieldLegs[1].fairYesBsPrice);
      expect(res.ladderedYesCostUsd).toBeGreaterThan(0);
      expect(res.ladderedYesCostUsd).toBeLessThan(res.singleStrikeYesCostUsd);
      expect(res.yesShieldCostSavingsUsd).toBeGreaterThan(0);

      // Put-call parity identity: digitalPutFairPriceBs + digitalCallFairPriceBs == 1
      const pCall = m.digitalCallFairPriceBs(143.66, expectedCenter, 0.82, 7 / 365);
      const pPut = m.digitalPutFairPriceBs(143.66, expectedCenter, 0.82, 7 / 365);
      expect(pCall + pPut).toBeCloseTo(1, 10);
    });

    it("detects negative-funding short squeezes (drags liveShortLiqPrice down, triggers deleverage_50 / full_flatten) and fires upside Escape", () => {
      // Negative funding squeeze: shorts pay -0.00025/hr (-219% APR)
      const delev = m.evaluateSymmetricShortDefense({
        entryPrice: 100,
        currentSpot: 100.5,
        pythSpot: 100.5,
        collateralUsd: 6_000,
        leverage: 12,
        currentHourlyFundingRate: -0.0002, // -175.2% APR
        hoursHeld: 48,
        hoursToExpiry: 24,
        positionSaltHash: 99,
      });
      // Accrued drain = 72000 * 0.0002 * 48 = $691.2 (11.52%), projected total = 72h -> $1036.8 (17.28% < 18%),
      // let's check sustainedNegativeAprHours or higher bleed:
      expect(delev.liveShortLiqPrice).toBeLessThan(delev.initialShortLiqPrice);
      expect(delev.anchoredEscapeTriggerPrice).toBeLessThan(delev.liveShortLiqPrice);

      const delevHit = m.evaluateSymmetricShortDefense({
        entryPrice: 100,
        currentSpot: 100.5,
        pythSpot: 100.5,
        collateralUsd: 6_000,
        leverage: 12,
        currentHourlyFundingRate: -0.00025, // -219% APR
        hoursHeld: 40, // bleed = 72000 * 0.00025 * 40 / 6000 = 12%
        hoursToExpiry: 30, // projected = 70h -> 21% >= 18%
        positionSaltHash: 99,
      });
      expect(delevHit.action).toBe("deleverage_50");

      const flattenFunding = m.evaluateSymmetricShortDefense({
        entryPrice: 100,
        currentSpot: 100.5,
        pythSpot: 100.5,
        collateralUsd: 6_000,
        leverage: 12,
        currentHourlyFundingRate: -0.0003,
        hoursHeld: 90, // 32.4% bleed >= 30%
        hoursToExpiry: 24,
        positionSaltHash: 99,
      });
      expect(flattenFunding.action).toBe("full_flatten");
      expect(flattenFunding.reason).toBe("negative_funding_squeeze_full_flatten");

      // Upside price squeeze breakout triggers confirmed Escape full_flatten
      const squeezeBreakout = m.evaluateSymmetricShortDefense({
        entryPrice: 100,
        currentSpot: 103.5,
        pythSpot: 103.4,
        collateralUsd: 6_000,
        leverage: 12,
        currentHourlyFundingRate: 0,
        hoursHeld: 1,
        hoursToExpiry: 167,
        positionSaltHash: 99,
      });
      expect(squeezeBreakout.action).toBe("full_flatten");
      expect(squeezeBreakout.reason).toBe("short_upside_escape_triggered");
    });
  });

  describe("Guard 3 (B3): evaluateOracleDesyncFailsafe", () => {
    const LIQ = 57.9;
    const TRIG = 60.15;

    it("fails safe to force_escape on frozen Pyth (> 2500ms) or blown-out Pyth confidence (> 1.5%) after >= 2 slots", () => {
      // Stale Pyth (4000ms) + 2 slots below trigger -> force_escape
      const stale2 = m.evaluateOracleDesyncFailsafe({
        side: "long",
        phoenixMark: 59.5,
        pythPrice: 61.4, // frozen at pre-crash price!
        pythAgeMs: 4_000,
        pythConfUsd: 0.05,
        liveLiqPrice: LIQ,
        triggerPrice: TRIG,
        consecutivePhoenixBreachSlots: 2,
      });
      expect(stale2.pythTrustworthy).toBe(false);
      expect(stale2.pythStale).toBe(true);
      expect(stale2.action).toBe("force_escape");
      expect(stale2.overridePyth).toBe(true);

      // Blown-out Pyth conf (2.5% > 1.5%) + 2 slots -> force_escape
      const confBlowout = m.evaluateOracleDesyncFailsafe({
        side: "long",
        phoenixMark: 59.6,
        pythPrice: 61.3,
        pythAgeMs: 400,
        pythConfUsd: 1.55,
        liveLiqPrice: LIQ,
        triggerPrice: TRIG,
        consecutivePhoenixBreachSlots: 2,
      });
      expect(confBlowout.pythTrustworthy).toBe(false);
      expect(confBlowout.pythConfBlowout).toBe(true);
      expect(confBlowout.action).toBe("force_escape");
    });

    it("triggers immediate emergency_flatten when Phoenix mark is within 1.8% of liveLiqPrice regardless of Pyth", () => {
      const emerg = m.evaluateOracleDesyncFailsafe({
        side: "long",
        phoenixMark: 58.8, // (58.8 - 57.9) / 58.8 = 1.53% <= 1.8%
        pythPrice: 61.47, // fresh but totally diverged!
        pythAgeMs: 200,
        pythConfUsd: 0.03,
        liveLiqPrice: LIQ,
        triggerPrice: TRIG,
        consecutivePhoenixBreachSlots: 1,
      });
      expect(emerg.inEmergencyLiqZone).toBe(true);
      expect(emerg.action).toBe("emergency_flatten");
      expect(emerg.overridePyth).toBe(true);

      // Short side parity: Phoenix mark within 1.8% below short liq
      const emergShort = m.evaluateOracleDesyncFailsafe({
        side: "short",
        phoenixMark: 105.0,
        pythPrice: 100.0,
        pythAgeMs: 200,
        pythConfUsd: 0.05,
        liveLiqPrice: 106.2, // (106.2 - 105.0) / 105.0 = 1.14% <= 1.8%
        triggerPrice: 102.5,
        consecutivePhoenixBreachSlots: 1,
      });
      expect(emergShort.action).toBe("emergency_flatten");
    });

    it("blocks 1-slot localized Phoenix spoof wicks without false triggers", () => {
      // Fresh Pyth at 61.45, 1-slot Phoenix spoof to 59.60 (headroom 2.85% > 1.8%) -> hold!
      const spoofFresh = m.evaluateOracleDesyncFailsafe({
        side: "long",
        phoenixMark: 59.6,
        pythPrice: 61.45,
        pythAgeMs: 300,
        pythConfUsd: 0.03,
        liveLiqPrice: LIQ,
        triggerPrice: TRIG,
        consecutivePhoenixBreachSlots: 1,
      });
      expect(spoofFresh.action).toBe("hold");
      expect(spoofFresh.overridePyth).toBe(false);

      // Even with stale Pyth, a 1-slot wick waits for slot 2 before overriding!
      const spoofStale1 = m.evaluateOracleDesyncFailsafe({
        side: "long",
        phoenixMark: 59.6,
        pythPrice: 61.45,
        pythAgeMs: 3_500,
        pythConfUsd: 0.03,
        liveLiqPrice: LIQ,
        triggerPrice: TRIG,
        consecutivePhoenixBreachSlots: 1,
      });
      expect(spoofStale1.action).toBe("hold");
    });
  });

  describe("Guard 4 (B4): planResidualEscapeSweep", () => {
    it("escalates slippage geometrically (50 -> 120 -> 250 -> 400 bps), enforces reduceOnly=true, and mints unique idempotency keys", () => {
      const a1 = m.planResidualEscapeSweep({
        targetCloseSol: 1_268.9,
        filledSoFarSol: 0,
        currentMark: 60.0,
        liveLiqPrice: 57.9, // 3.5% headroom
        side: "long",
        attemptNumber: 1,
        prevOrderIdempotencyKey: "esc-vault42",
      });
      const a2 = m.planResidualEscapeSweep({
        targetCloseSol: 1_268.9,
        filledSoFarSol: 550.0,
        currentMark: 59.9,
        liveLiqPrice: 57.9, // 3.34% headroom
        side: "long",
        attemptNumber: 2,
        prevOrderIdempotencyKey: a1.attemptIdempotencyKey,
      });
      const a3 = m.planResidualEscapeSweep({
        targetCloseSol: 1_268.9,
        filledSoFarSol: 980.0,
        currentMark: 59.8,
        liveLiqPrice: 57.9, // 3.18% headroom
        side: "long",
        attemptNumber: 3,
        prevOrderIdempotencyKey: a2.attemptIdempotencyKey,
      });

      expect(a1.slippageBps).toBe(50);
      expect(a2.slippageBps).toBe(120);
      expect(a3.slippageBps).toBe(250);
      expect(a1.reduceOnly).toBe(true);
      expect(a2.reduceOnly).toBe(true);
      expect(a3.reduceOnly).toBe(true);
      expect(a1.cancelPreviousOrderFirst).toBe(false);
      expect(a2.cancelPreviousOrderFirst).toBe(true);
      expect(a2.remainingSol).toBeCloseTo(718.9, 6);
      expect(a1.limitPrice).toBeCloseTo(60.0 * (1 - 0.005), 8);
      // Every retry key strictly distinct & deterministic
      expect(new Set([a1.attemptIdempotencyKey, a2.attemptIdempotencyKey, a3.attemptIdempotencyKey]).size).toBe(3);

      // Emergency proximity (< 1.5% from liq) jumps immediately to 400 bps marketable IOC
      const emerg = m.planResidualEscapeSweep({
        targetCloseSol: 1_268.9,
        filledSoFarSol: 600,
        currentMark: 58.6,
        liveLiqPrice: 57.9, // 1.19% < 1.5%
        side: "long",
        attemptNumber: 1,
        prevOrderIdempotencyKey: "esc-emerg",
      });
      expect(emerg.isEmergencyMarketableIoc).toBe(true);
      expect(emerg.orderType).toBe("marketable_ioc");
      expect(emerg.slippageBps).toBe(400);

      // Complete fill requires no sweep
      const done = m.planResidualEscapeSweep({
        targetCloseSol: 1_268.9,
        filledSoFarSol: 1_268.9,
        currentMark: 59.8,
        liveLiqPrice: 57.9,
        side: "long",
        attemptNumber: 3,
        prevOrderIdempotencyKey: a3.attemptIdempotencyKey,
      });
      expect(done.needsSweep).toBe(false);
      expect(done.remainingSol).toBe(0);
    });
  });

  describe("Guard 5 (B7): evaluateChopCooldownHysteresis", () => {
    it("enforces exponential cooldown (0h -> 2h -> 6h -> 16h), leverage step-down (13x -> 8x -> 5x -> 3x), and widens trigger to 0.52 in chop", () => {
      const t0 = m.evaluateChopCooldownHysteresis({
        recentStopouts24h: 1,
        hoursSinceLastStopout: 0,
        baseLeverage: 13,
        realizationRatio24h: 0.15,
      });
      expect(t0.chopRegimeActive).toBe(false);
      expect(t0.requiredCooldownHours).toBe(0);
      expect(t0.recommendedLeverage).toBe(13);
      expect(t0.recommendedTriggerFracOfLiq).toBeCloseTo(0.36, 8);
      expect(t0.canReenter).toBe(true);

      const t1Blocked = m.evaluateChopCooldownHysteresis({
        recentStopouts24h: 2,
        hoursSinceLastStopout: 1.0,
        baseLeverage: 13,
        realizationRatio24h: 0.12,
      });
      expect(t1Blocked.chopRegimeActive).toBe(true);
      expect(t1Blocked.requiredCooldownHours).toBe(2);
      expect(t1Blocked.remainingCooldownHours).toBeCloseTo(1.0, 8);
      expect(t1Blocked.canReenter).toBe(false);
      expect(t1Blocked.recommendedLeverage).toBe(8);
      expect(t1Blocked.recommendedTriggerFracOfLiq).toBeCloseTo(0.52, 8);

      const t2 = m.evaluateChopCooldownHysteresis({
        recentStopouts24h: 3,
        hoursSinceLastStopout: 6.0,
        baseLeverage: 13,
        realizationRatio24h: 0.10,
      });
      expect(t2.requiredCooldownHours).toBe(6);
      expect(t2.canReenter).toBe(true);
      expect(t2.recommendedLeverage).toBe(5);
      expect(t2.recommendedTriggerFracOfLiq).toBeCloseTo(0.52, 8);

      const t3 = m.evaluateChopCooldownHysteresis({
        recentStopouts24h: 4,
        hoursSinceLastStopout: 5.0,
        baseLeverage: 13,
        realizationRatio24h: 0.08,
      });
      expect(t3.requiredCooldownHours).toBe(16);
      expect(t3.canReenter).toBe(false);
      expect(t3.recommendedLeverage).toBe(3);
      expect(t3.recommendedTriggerFracOfLiq).toBeCloseTo(0.52, 8);

      // Confirmed directional breakout relaxes cooldown on 2 stops
      const breakout = m.evaluateChopCooldownHysteresis({
        recentStopouts24h: 2,
        hoursSinceLastStopout: 0.5,
        baseLeverage: 13,
        realizationRatio24h: 0.78,
      });
      expect(breakout.trendBreakoutConfirmed).toBe(true);
      expect(breakout.chopRegimeActive).toBe(false);
      expect(breakout.requiredCooldownHours).toBe(0);
      expect(breakout.canReenter).toBe(true);
      expect(breakout.recommendedLeverage).toBe(13);
    });

    it("handles persistent >=4-slot basis blowout, short residual sweeps, and rejects invalid inputs across Guards 2-5", () => {
      // Guard 3: persistent 4-slot basis blowout overrides fresh diverged Pyth
      const basis4 = m.evaluateOracleDesyncFailsafe({
        side: "long",
        phoenixMark: 59.3, // headroom = 2.36% > 1.8%, diverged -3.5% from fresh Pyth
        pythPrice: 61.45,
        pythAgeMs: 250,
        pythConfUsd: 0.04,
        liveLiqPrice: 57.9,
        triggerPrice: 60.15,
        consecutivePhoenixBreachSlots: 4,
      });
      expect(basis4.action).toBe("force_escape");
      expect(basis4.overridePyth).toBe(true);
      expect(basis4.reason).toBe("persistent_phoenix_basis_blowout_failsafe");

      // Guard 4: short-side residual sweep buys asks above mark with strict reduceOnly
      const shortSweep = m.planResidualEscapeSweep({
        targetCloseSol: 500,
        filledSoFarSol: 200,
        currentMark: 150,
        liveLiqPrice: 157, // 4.67% headroom
        side: "short",
        attemptNumber: 2,
        prevOrderIdempotencyKey: "short-esc-1",
      });
      expect(shortSweep.orderSide).toBe("buy");
      expect(shortSweep.reduceOnly).toBe(true);
      expect(shortSweep.slippageBps).toBe(120);
      expect(shortSweep.limitPrice).toBeCloseTo(150 * 1.012, 8);

      // Invalid domain checks
      expect(() =>
        m.evaluateSymmetricShortDefense({
          entryPrice: -10,
          currentSpot: 100,
          pythSpot: 100,
          collateralUsd: 6000,
          leverage: 12,
          currentHourlyFundingRate: 0,
          hoursHeld: 1,
          hoursToExpiry: 10,
          positionSaltHash: 1,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateOracleDesyncFailsafe({
          side: "long",
          phoenixMark: Number.NaN,
          pythPrice: 60,
          pythAgeMs: 100,
          pythConfUsd: 0.05,
          liveLiqPrice: 55,
          triggerPrice: 58,
          consecutivePhoenixBreachSlots: 1,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.planResidualEscapeSweep({
          targetCloseSol: 100,
          filledSoFarSol: 0,
          currentMark: 60,
          liveLiqPrice: 55,
          side: "long",
          attemptNumber: 0,
          prevOrderIdempotencyKey: "k",
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.evaluateChopCooldownHysteresis({
          recentStopouts24h: -1,
          hoursSinceLastStopout: 0,
          baseLeverage: 13,
          realizationRatio24h: 0.2,
        }),
      ).toThrow(RangeError);
    });
  });
});
